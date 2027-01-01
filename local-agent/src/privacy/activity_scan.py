"""Local audit metadata, explicit mask views, or typed UTF-16 offsets only."""
import json
import os
import re
from pathlib import Path
import sys
import time

ALLOWED = {'SECRET_KEY', 'PASSWORD', 'AUTH_TOKEN', 'PRIVATE_KEY', 'PERSON', 'EMAIL',
           'PHONE', 'FINANCIAL_ID', 'GOV_ID', 'NETWORK_ID', 'LOCATION'}
# Model tokens can omit punctuation, whitespace, or digits within a number.
# Never bridge lines or consume trailing whitespace when joining phone pieces.
PHONE = re.compile(
    r'(?<!\w)(?:\+?\(?\d(?:[() \t-]{0,4}\d){9,14}|\d{3}\.\d{3}\.\d{4})(?!\d)')
LABELED_PHONE = re.compile(
    r'(?i)\b(?:phone|mobile|tel|call)\b[ \t:=]*(\+?\(?\d(?:[(). \t-]{0,4}\d){6,14})(?!\d)')
MAX_CHARS = 65536
# Allow escaped surrogate pairs plus JSON framing for all 128 strings.
MAX_LINE = 12 * MAX_CHARS + 1024


def merge(spans):
    merged = []
    for start, end in sorted(spans):
        if merged and start <= merged[-1][1]:
            merged[-1] = merged[-1][0], max(end, merged[-1][1])
        else:
            merged.append((start, end))
    return merged


def mask(text, spans):
    parts = []
    cursor = count = 0
    for start, end in merge(spans):
        parts.extend((text[cursor:start], '[PRIVATE]'))
        count += 1
        cursor = end
    parts.append(text[cursor:])
    return ''.join(parts), count


def findings(text, detector, categories):
    import private_file
    model = merge(detector.spans(text, categories))
    rules = private_file.code_profile.rule_matches(text, private_file.RULES)
    return model, [span for _, span in rules]


def scan(texts, detector):
    start = time.monotonic_ns()
    categories = set()
    models = masks = 0
    for text in texts:
        if not text:
            continue
        model, rules = findings(text, detector, categories)
        models += len(model)
        masks += mask(text, model + rules)[1]
        if max(models, masks) > 10000 or not categories <= ALLOWED:
            raise ValueError
    return dict(modelStatus='onnx', modelCategories=sorted(categories),
                modelCount=models, auditMaskCount=masks,
                modelLatencyMs=min(60000, (time.monotonic_ns() - start) // 1_000_000))


# The audit assignment rule consumes the remainder of a line. For local edits
# isolate individual values, including quoted strings and adjacent assignments.
ASSIGNMENT = re.compile(
    r"""(?ix)\b(?P<key>[\w-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|authorization)|pwd)
    ["']?[ \t]*[:=][ \t]*(?:bearer[ \t]+)?
    (?:"(?P<double>(?:\\[^\r\n]|[^"\\\r\n])*)"|'(?P<single>(?:\\[^\r\n]|[^'\\\r\n])*)'
    |`(?P<template>(?:\\[^\r\n]|[^`\\\r\n])*)`
    |(?P<plain>[^\s,;}\]]+(?:[ \t]+(?![\w-]+[ \t]*[:=])[^\s,;}\]]+)*))""")


def rule_spans(text):
    import private_file
    kinds = ['EMAIL', None, 'AUTH_TOKEN', 'PRIVATE_KEY', 'SECRET_KEY']
    for index, (start, end) in private_file.code_profile.rule_matches(text, private_file.RULES):
        if index == private_file.code_profile.ASSIGNMENT_RULE:
            continue
        kind = kinds[index]
        if index == 4 and text.startswith('gh', start):
            kind = 'AUTH_TOKEN'
        yield start, end, kind, 4 if kind == 'PRIVATE_KEY' else 1
    for pattern, group in ((PHONE, 0), (LABELED_PHONE, 1)):
        for match in pattern.finditer(text):
            yield *match.span(group), 'PHONE', 1
    for match in ASSIGNMENT.finditer(text):
        key = match['key'].lower()
        if key.endswith(('password', 'passwd', 'pwd')):
            kind = 'PASSWORD'
        elif key.endswith(('token', 'authorization')):
            kind = 'AUTH_TOKEN'
        else:
            kind = 'SECRET_KEY'
        yield *match.span(match.lastgroup), kind, 3


def typed_spans(text, detector):
    # Detector adds one category immediately before yielding each token.
    categories = set()
    candidates = list(rule_spans(text))
    for start, end in detector.spans(text, categories):
        if len(categories) != 1 or not categories <= ALLOWED or not 0 <= start < end <= len(text):
            raise ValueError
        kind = categories.pop()
        # Grouped card numbers also satisfy the permissive phone pattern.
        candidates.append((start, end, kind, 2 if kind == 'FINANCIAL_ID' else 0))

    merged = []
    for start, end, kind, priority in sorted(candidates):
        while end > start and text[end - 1].isspace():
            end -= 1
        if start == end:
            continue
        if merged:
            left, right, previous, rank = merged[-1]
            if start < right or (kind == previous and (start == right or
                    kind in ('PERSON', 'LOCATION', 'FINANCIAL_ID') and not text[right:start].strip(' \t'))):
                # Keep the union for coverage; explicit rules outrank token labels.
                merged[-1] = (left, max(right, end), kind if priority > rank else previous,
                              max(priority, rank))
                continue
        merged.append((start, end, kind, priority))
    if len(merged) > 10000:
        raise ValueError
    offsets = [0]
    for char in text:
        offsets.append(offsets[-1] + (2 if ord(char) > 0xffff else 1))
    return [dict(start=offsets[a], end=offsets[b], kind=k) for a, b, k, _ in merged]


def request(line, detector):
    try:
        texts = json.loads(line.decode('utf-8'))
        if isinstance(texts, dict) and texts.keys() in ({'spans'}, {'mask'}):
            operation, text = next(iter(texts.items()))
            if not isinstance(text, str) or len(text.encode('utf-8')) > MAX_CHARS:
                raise ValueError
            if operation == 'spans':
                return typed_spans(text, detector)
            categories = set()
            model, rules = findings(text, detector, categories)
            rules.extend(match.span() for match in PHONE.finditer(text))
            rules.extend(match.span(1) for match in LABELED_PHONE.finditer(text))
            view, count = mask(text, model + rules)
            if max(len(model), count) > 10000 or not categories <= ALLOWED:
                raise ValueError
            return view
        if (not isinstance(texts, list) or len(texts) > 128
                or not all(isinstance(text, str) for text in texts)
                or sum(map(len, texts)) > MAX_CHARS):
            raise ValueError
        for text in texts:
            text.encode('utf-8')  # reject unpaired escaped surrogates
        return scan(texts, detector)
    except Exception:
        return {'modelStatus': 'failed'}


def main(output):
    import private_file
    if 'PFAI_MODEL_DIR' in os.environ:
        directory = Path(os.environ['PFAI_MODEL_DIR'])
        if not directory.is_absolute() or not directory.is_dir():
            raise ValueError
        private_file.MODEL = directory
    detector = private_file.Detector()
    print('{"ready":true}', file=output, flush=True)
    source = sys.stdin.buffer
    while line := source.readline(MAX_LINE + 1):
        if len(line) > MAX_LINE:
            while line and not line.endswith(b'\n'):
                line = source.readline(MAX_LINE + 1)
            result = {'modelStatus': 'failed'}
        else:
            result = request(line, detector)
        del line
        print(json.dumps(result, separators=(',', ':')), file=output, flush=True)
        del result


if __name__ == '__main__':
    # Suppress native runtime diagnostics as well as Python exception text.
    try:
        with os.fdopen(os.dup(1), 'w', encoding='ascii') as output:
            with open(os.devnull, 'wb') as sink:
                os.dup2(sink.fileno(), 1)
                os.dup2(sink.fileno(), 2)
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            main(output)
    except (Exception, KeyboardInterrupt):
        sys.exit(1)
