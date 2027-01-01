import hashlib
import json
from pathlib import Path
from prepare import TYPES


def verify():
    previous = set()
    report = json.loads(Path("splits.json").read_text())
    for split in ["train","val","test"]:
        current = set()
        counts = dict.fromkeys(TYPES,0)
        negatives = 0
        with open(split+".jsonl",encoding="utf8") as f:
            for n,line in enumerate(f,1):
                row = json.loads(line)
                text = row["text"]
                digest = hashlib.sha256(" ".join(text.casefold().split()).encode()).digest()
                current.add(digest)
                end = 0
                negatives += not row["spans"]
                for span in row["spans"]:
                    if not end <= span["start"] < span["end"] <= len(text):
                        raise ValueError(f"Bad span at {split} row {n}")
                    end = span["end"]
                    counts[span["label"]] += 1
        if current & previous or min(counts.values()) <= 0:
            raise ValueError("Text leakage or missing category")
        if report[split] != dict(rows=n,negatives=negatives,entities=counts):
            raise ValueError("Split report mismatch")
        previous.update(current)
        print(split,n,counts)
    print("Verified all 11 categories and disjoint normalized text groups.")


if __name__ == "__main__":
    verify()
