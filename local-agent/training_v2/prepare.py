"""Rebuild from the two original JSONL files, without modifying them."""
import hashlib
import json
import random
import sys
from collections import Counter, defaultdict
from pathlib import Path

TYPES = "SECRET_KEY PASSWORD AUTH_TOKEN PRIVATE_KEY PERSON EMAIL PHONE FINANCIAL_ID GOV_ID NETWORK_ID LOCATION".split()
LABELS = ["O"] + [f"{prefix}-{name}" for name in TYPES for prefix in "BI"]


def prepare(root):
    rows = {}
    audit = Counter()
    for source in ["merged_train.jsonl", "merged_val.jsonl"]:
        with (root / source).open(encoding="utf8") as f:
            for line in f:
                audit["input"] += 1
                row = json.loads(line)
                text = row["text"]
                if not text.strip():
                    audit["empty"] += 1
                    continue
                spans = rows.setdefault(text, set())
                for s in row["spans"]:
                    a, b, label = s["start"], s["end"], s["label"]
                    if not 0 <= a < b <= len(text) or label not in TYPES:
                        raise ValueError("Invalid annotation")
                    spans.add((a, b, label))

    groups = defaultdict(list)
    for text, spans in rows.items():
        ordered = sorted(spans)
        if any(a[1] > b[0] for a, b in zip(ordered, ordered[1:])):
            audit["conflicting_texts"] += 1
            continue
        key = hashlib.sha256(" ".join(text.casefold().split()).encode()).digest()
        groups[key].append((text, ordered))
    audit["unique_texts"] = len(rows)
    del rows
    freq = Counter(label for group in groups.values() for _, spans in group for _, _, label in spans)
    buckets = defaultdict(list)
    for group in groups.values():
        anchor = min((label for _, spans in group for _, _, label in spans),
                     key=freq.get, default="negative")
        buckets[anchor].append(group)
    rng = random.Random(42)
    splits = defaultdict(list)
    for bucket in buckets.values():
        rng.shuffle(bucket)
        n = max(1, round(len(bucket) * .05))
        for index, group in enumerate(bucket):
            split = "val" if index < n else "test" if index < 2*n else "train"
            splits[split].extend(group)
    report = {"audit": audit}
    for split, items in splits.items():
        rng.shuffle(items)
        counts = Counter()
        with open(split+".jsonl", "w", encoding="utf8", newline="\n") as out:
            for text, spans in items:
                counts.update(c for _, _, c in spans)
                out.write(json.dumps(dict(text=text, spans=[dict(start=a,end=b,label=c)
                    for a,b,c in spans]), ensure_ascii=False)+"\n")
        if set(counts) != set(TYPES):
            raise ValueError("Missing category in "+split)
        report[split] = dict(rows=len(items), negatives=sum(not s for _,s in items), entities=counts)
    Path("splits.json").write_text(json.dumps(report, indent=2))
    print(report)


if __name__ == "__main__":
    prepare(Path(sys.argv[1]))
