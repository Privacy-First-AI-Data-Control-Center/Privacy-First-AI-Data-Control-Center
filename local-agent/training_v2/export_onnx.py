"""Export FP32 and optionally qualify a quantized candidate on the validation split."""
import argparse
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
from transformers import AutoModelForTokenClassification, AutoTokenizer
from encode import records
from train_ner import metrics, TYPES


class Logits(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, input_ids, attention_mask):
        return self.model(input_ids=input_ids, attention_mask=attention_mask).logits


def session(path):
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    return ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])


def score(runtime):
    pred, truth = [], []
    for row in records("val"):
        ids = np.asarray([row["input_ids"]],dtype=np.int64)
        logits = runtime.run(None, {"input_ids":ids,"attention_mask":np.ones_like(ids)})[0]
        pred.append(logits[0].argmax(-1))
        truth.append(np.asarray(row["labels"]))
    return metrics((pred, truth))


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--int8",action="store_true")
    p.add_argument("--smoke",action="store_true")
    args = p.parse_args()
    base = Path("smoke" if args.smoke else "checkpoints")
    out = base/"onnx_fp32"
    out.mkdir(exist_ok=True)
    model = AutoModelForTokenClassification.from_pretrained(base/"best").eval()
    tok = AutoTokenizer.from_pretrained(base/"best")
    model.config.save_pretrained(out)
    tok.save_pretrained(out)
    wrapper = Logits(model).eval()
    x = torch.ones((1,32),dtype=torch.long)
    names = ["input_ids","attention_mask"]
    torch.onnx.export(wrapper,(x,x),str(out/"model.onnx"),opset_version=17,
        input_names=names,output_names=["logits"],dynamo=False,
        dynamic_axes={k:{0:"batch",1:"tokens"} for k in names+["logits"]})
    fp = session(out/"model.onnx")
    with torch.no_grad():
        for length in [7, 63, 256]:
            ids = torch.randint(1, 12000,(1,length))
            mask = torch.ones_like(ids)
            actual = fp.run(None,dict(zip(names,[ids.numpy(),mask.numpy()])))[0]
            np.testing.assert_allclose(actual,wrapper(ids,mask).numpy(),rtol=1e-3,atol=1e-3)
    print("FP32 parity passed",out)
    if args.int8:
        from onnxruntime.quantization import quantize_dynamic, QuantType
        candidate = base/"candidate_int8.onnx"
        quantize_dynamic(str(out/"model.onnx"),str(candidate),weight_type=QuantType.QInt8,
                         op_types_to_quantize=["MatMul"],per_channel=True,reduce_range=True)
        baseline, quant = score(fp), score(session(candidate))
        (base/"comparison.json").write_text(json.dumps({"fp32":baseline,"int8":quant},indent=2))
        for name in TYPES:
            for metric in ["precision","recall","f1"]:
                key = name+"_"+metric
                if quant[key] < baseline[key] - .02:
                    raise SystemExit("INT8 rejected at "+key+". Keep FP32.")
        print("INT8 within two percentage points per metric. Review absolute scores before use.")


if __name__ == "__main__":
    main()
