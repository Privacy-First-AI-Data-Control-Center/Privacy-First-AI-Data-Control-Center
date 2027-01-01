import json
from collections import Counter
from pathlib import Path
from tokenizers import Tokenizer
from prepare import LABELS, TYPES

def windows(tokenizer, row):
    enc = tokenizer.encode(row["text"], add_special_tokens=False)
    ids = enc.ids
    spans = row["spans"]
    labels = []
    i, last = 0, -1
    for start, end in enc.offsets:
        while i < len(spans) and spans[i]["end"] <= start:
            i += 1
        if i < len(spans) and spans[i]["start"] < end and start < end:
            labels.append(1 + TYPES.index(spans[i]["label"]) * 2 + int(last == i))
            last = i
        else:
            labels.append(0)
    start = 0
    while start < len(ids):
        end = min(start+254, len(ids))
        while end < len(ids) and end > start and labels[end] and labels[end] % 2 == 0:
            end -= 1
        if end == start:  # entity longer than the entire window
            end = start + 254
            labels[end] -= 1
        yield dict(input_ids=[tokenizer.token_to_id("[CLS]"), *ids[start:end],
                              tokenizer.token_to_id("[SEP]")], labels=[-100,*labels[start:end],-100])
        start = end


def records(split):
    tokenizer = Tokenizer.from_file("tokenizer/tokenizer.json")
    tokenizer.no_truncation()
    tokenizer.no_padding()
    with open(split+".jsonl", encoding="utf8") as data:
        for line in data:
            yield from windows(tokenizer, json.loads(line))


if __name__ == "__main__":
    for split in ["val","test","train"]:
        count = Counter()
        for n, row in enumerate(records(split), 1):
            count.update(row["labels"])
        assert all(count[i] for i in range(1, len(LABELS), 2))
        report = dict(windows=n, counts={name:count[i] for i,name in enumerate(LABELS)})
        Path(split+"_tokens.json").write_text(json.dumps(report, indent=2))
        print(split, report, flush=True)
