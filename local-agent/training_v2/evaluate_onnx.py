"""Evaluate the deployed ONNX model and the full local pipeline on the held-out test split.

Run from training_v2:  ../.venv/bin/python evaluate_onnx.py
Writes aggregate counts to checkpoints/deployed_eval.json. No text or values are saved.

windows   Token-aligned entity scores per window. Same definition as test_results.json
          (seqeval default mode), so it independently checks the exported model.
documents Whole documents through the code the hooks use. An entity counts as protected
          only if every non-space character is masked. Requests the gate stops are
          reported separately, because nothing is sent for them.
"""
import argparse
import json
import platform
import re
import subprocess
import sys
import time
from collections import Counter
from itertools import islice
from multiprocessing import get_context
from pathlib import Path

import numpy as np
import onnxruntime as ort

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "src/privacy"))
from private_file import MODEL, Detector, RULES
from encode import records
from prepare import LABELS, TYPES

RULE_LABELS = ("EMAIL", "SECRET_KEY", "AUTH_TOKEN", "PRIVATE_KEY", "SECRET_KEY")
detector = None


def start():
    global detector
    detector = Detector()
    # One thread per process gives the best batch throughput. Weights and runtime are unchanged.
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    detector.session = ort.InferenceSession(str(MODEL / "model.onnx"), options,
                                            providers=["CPUExecutionProvider"])


def latency(documents=300):
    """The worker's own settings (4 threads), one document at a time, with nothing else running."""
    single = Detector()
    with open("test.jsonl", encoding="utf8") as f:
        texts = [json.loads(line)["text"] for line in islice(f, documents)]
    list(single.spans(texts[0]))
    times = []
    for text in texts:
        began = time.perf_counter()
        list(single.spans(text))
        times.append((time.perf_counter() - began) * 1000)
    return dict(documents=len(times), median_characters=int(np.median([len(t) for t in texts])),
                **{k: round(float(np.percentile(times, q)), 1)
                   for k, q in [("p50", 50), ("p95", 95), ("p99", 99)]})


def entities(tags):
    found, begin, kind = set(), 0, None
    for i, tag in enumerate([*tags, 0]):
        name = LABELS[tag]
        prefix, label = (name[0], name[2:]) if tag else ("O", None)
        if kind and (label != kind or prefix == "B"):
            found.add((kind, begin, i))
            kind = None
        if label and not kind:
            kind, begin = label, i
    return found


def score_window(row):
    ids = np.array([row["input_ids"]], dtype=np.int64)
    logits = detector.session.run(None, {"input_ids": ids, "attention_mask": np.ones_like(ids)})[0]
    truth = np.array(row["labels"])
    keep = truth != -100
    gold, pred = entities(truth[keep]), entities(logits[0].argmax(-1)[keep])
    return [Counter(x[0] for x in s) for s in (gold & pred, pred, gold)]


def scan(line):
    row = json.loads(line)
    text, labels = row["text"], set()
    model = [list(map(int, s)) for s in detector.spans(text, labels)] if text else []
    rules, rule_labels = [], set()
    for category, rule in zip(RULE_LABELS, RULES, strict=True):
        for match in re.finditer(rule, text):
            rules.append(list(match.span(1)))
            rule_labels.add(category)
    return row, model, sorted(labels), rules, sorted(rule_labels)


def gate(items):
    """items: (text, labels, spans). Returns merged spans, or a stop reason."""
    process = subprocess.Popen(["node", "--import", "tsx", "training_v2/evaluate_gate.ts"],
                               cwd=HERE.parent, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
    results = []
    for text, labels, spans in items:
        process.stdin.write(json.dumps(dict(tool="Read", path="sample.txt", text=text,
                                            labels=labels, spans=spans)) + "\n")
        process.stdin.flush()
        results.append(json.loads(process.stdout.readline()))
    process.stdin.close()
    if process.wait():
        raise RuntimeError("Gate failed")
    return results


def coverage(rows, results):
    total, full, partial, stopped_entities = Counter(), Counter(), Counter(), Counter()
    stops, clean, over, clean_docs, touched = Counter(), 0, 0, 0, 0
    for row, result in zip(rows, results, strict=True):
        text = row["text"]
        if isinstance(result, str):
            stops[result] += 1
            stopped_entities.update(s["label"] for s in row["spans"])
            continue
        space = np.array([c.isspace() for c in text])
        mask, gold = np.zeros(len(text), bool), np.zeros(len(text), bool)
        for a, b in result:
            mask[a:b] = True
        for s in row["spans"]:
            a, b, label = s["start"], s["end"], s["label"]
            gold[a:b] = True
            seen = mask[a:b][~space[a:b]]
            total[label] += 1
            full[label] += bool(seen.all())
            partial[label] += bool(seen.any() and not seen.all())
        clean += int((~gold & ~space).sum())
        over += int((mask & ~gold & ~space).sum())
        if not row["spans"]:
            clean_docs += 1
            touched += bool(mask.any())
    everything = sum(total.values())
    return dict(
        documents_sent=len(rows) - sum(stops.values()), documents_stopped=dict(stops),
        entities_in_stopped_documents=sum(stopped_entities.values()),
        entities_sent=everything,
        fully_masked=round(sum(full.values()) / everything, 4),
        partly_masked=round(sum(partial.values()) / everything, 4),
        not_masked=round(1 - (sum(full.values()) + sum(partial.values())) / everything, 4),
        non_sensitive_characters_masked=round(over / clean, 4),
        documents_without_entities=clean_docs, of_those_with_any_mask=touched,
        per_category={t: dict(entities=total[t], fully_masked=round(full[t] / total[t], 4),
                              partly_masked=round(partial[t] / total[t], 4))
                      for t in TYPES if total[t]})


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--limit", type=int, help="First N windows and documents, for a quick check")
    p.add_argument("--workers", type=int, default=5)
    a = p.parse_args()
    report = dict(split="test", limit=a.limit, machine=dict(
        cpu=next((x.split(":")[1].strip() for x in Path("/proc/cpuinfo").read_text().splitlines()
                  if x.startswith("model name")), platform.processor()),
        python=platform.python_version(), workers=a.workers))
    report["model_latency_ms"] = latency()
    print("latency", report["model_latency_ms"], flush=True)
    with get_context("spawn").Pool(a.workers, start) as pool:
        hit, pred, gold, n = Counter(), Counter(), Counter(), 0
        for h, q, g in pool.imap_unordered(score_window, islice(records("test"), a.limit), 32):
            hit += h; pred += q; gold += g; n += 1
        scores = {}
        for t in TYPES:
            precision, recall = hit[t] / max(pred[t], 1), hit[t] / max(gold[t], 1)
            scores[t] = dict(precision=precision, recall=recall, support=gold[t],
                             f1=2 * precision * recall / max(precision + recall, 1e-12))
        micro = [sum(hit.values()) / sum(c.values()) for c in (pred, gold)]
        report["windows"] = dict(count=n, macro_f1=sum(s["f1"] for s in scores.values()) / len(TYPES),
                                 micro_f1=2 * micro[0] * micro[1] / sum(micro), per_category=scores)
        print("windows", n, "macro F1", report["windows"]["macro_f1"], flush=True)
        with open("test.jsonl", encoding="utf8") as f:
            scans = list(pool.imap(scan, islice(f, a.limit), 16))
    rows = [s[0] for s in scans]
    report["documents"] = dict(
        count=len(rows),
        model_only=coverage(rows, [s[1] for s in scans]),
        rules_only=coverage(rows, gate((s[0]["text"], s[4], s[3]) for s in scans)),
        deployed_pipeline=coverage(rows, gate((s[0]["text"], sorted({*s[2], *s[4]}), s[1] + s[3])
                                             for s in scans)))
    name = "deployed_eval.json" if a.limit is None else "deployed_eval_limited.json"
    Path("checkpoints", name).write_text(json.dumps(report, indent=2) + "\n")
    for k, v in report["documents"].items():
        if k != "count":
            print(k, {x: y for x, y in v.items() if x != "per_category"})


if __name__ == "__main__":
    main()
