import argparse
import json
from itertools import islice
from pathlib import Path

import torch
from datasets import Dataset
from transformers import (AutoModelForTokenClassification, AutoTokenizer,
    DataCollatorForTokenClassification, Trainer, TrainingArguments, set_seed)
from prepare import LABELS, TYPES
from encode import records


def metrics(pair):
    from seqeval.metrics import classification_report
    pred, truth = pair
    def tags(data):
        return [[LABELS[i] for i in row[mask != -100]] for row, mask in zip(data, truth)]
    report = classification_report(tags(truth), tags(pred), output_dict=True, zero_division=0)
    return {name.replace(" ", "_")+"_"+key.replace("f1-score", "f1"): float(score)
            for name, values in report.items() for key, score in values.items()}


def weights(counts):
    # Keep background at its natural mass. Divide positive mass equally among types.
    target = sum(counts[x] for x in LABELS[1:]) / len(TYPES)
    result = [1.]
    for name in TYPES:
        result.extend([target / (counts["B-"+name]+counts["I-"+name])] * 2)
    return torch.tensor(result)


class BalancedTrainer(Trainer):
    def compute_loss(self, model, inputs, return_outputs=False, num_items_in_batch=None):
        labels = inputs.pop("labels")
        outputs = model(**inputs)
        loss = torch.nn.functional.cross_entropy(outputs.logits.float().flatten(0,1),
                labels.flatten(), weight=self.class_weights.to(labels.device), reduction="sum")
        loss = loss / (labels != -100).sum().clamp_min(1)
        return (loss, outputs) if return_outputs else loss


def data(split, smoke):
    if smoke:
        return Dataset.from_list(list(islice(records(split), 32)))
    return Dataset.from_generator(records, gen_kwargs={"split": split}, cache_dir=".cache_ner")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--model", default="microsoft/deberta-v3-xsmall")
    p.add_argument("--batch", type=int, default=4)
    p.add_argument("--accum", type=int, default=8)
    p.add_argument("--epochs", type=int, default=3)
    p.add_argument("--resume", action="store_true")
    p.add_argument("--smoke", action="store_true")
    a = p.parse_args()
    set_seed(42)
    root = Path("smoke" if a.smoke else "checkpoints")
    root.mkdir(exist_ok=True)
    cuda = torch.cuda.is_available()
    if not cuda and not a.smoke:
        p.error("No CUDA device. Check NVIDIA driver and PyTorch installation.")
    print(torch.cuda.get_device_name() if cuda else "CPU")
    tok = AutoTokenizer.from_pretrained("tokenizer")
    model = AutoModelForTokenClassification.from_pretrained(a.model, num_labels=len(LABELS),
        id2label=dict(enumerate(LABELS)), label2id={v:i for i,v in enumerate(LABELS)})
    train, val = data("train", a.smoke), data("val", a.smoke)
    config = TrainingArguments(output_dir=str(root), eval_strategy="epoch", save_strategy="epoch",
        load_best_model_at_end=True, metric_for_best_model="macro_avg_f1", greater_is_better=True,
        save_total_limit=2, per_device_train_batch_size=a.batch, per_device_eval_batch_size=a.batch,
        gradient_accumulation_steps=1 if a.smoke else a.accum, num_train_epochs=a.epochs,
        max_steps=2 if a.smoke else -1, learning_rate=3e-5, weight_decay=.01, warmup_ratio=.05,
        bf16=cuda and torch.cuda.is_bf16_supported(), fp16=cuda and not torch.cuda.is_bf16_supported(),
        eval_accumulation_steps=16, report_to="none", logging_steps=50, seed=42)
    trainer = BalancedTrainer(model=model,args=config,train_dataset=train,eval_dataset=val,
        processing_class=tok, data_collator=DataCollatorForTokenClassification(tok,pad_to_multiple_of=8),
        compute_metrics=metrics, preprocess_logits_for_metrics=lambda x,y:x.argmax(-1))
    trainer.model_accepts_loss_kwargs = False
    trainer.class_weights = weights(json.loads(Path("train_tokens.json").read_text())["counts"])
    (root/"weights.json").write_text(json.dumps(dict(zip(LABELS,trainer.class_weights.tolist())),indent=2))
    trainer.train(resume_from_checkpoint=True if a.resume else None)
    trainer.save_model(str(root/"best"))
    tok.save_pretrained(root/"best")
    (root/"best/labels.json").write_text(json.dumps({"labels": LABELS}, indent=2))
    for split, ds in [("val", val), ("test", data("test", a.smoke))]:
        result = trainer.evaluate(ds, metric_key_prefix=split)
        if not a.smoke and any(result.get(f"{split}_{name}_support",0)<=0 for name in TYPES):
            raise ValueError("Incomplete evaluation")
        trainer.save_metrics(split,result)


if __name__ == "__main__":
    main()
