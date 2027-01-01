"""Shared path for parsed TypeScript: mask literals, not statements.

Used by automatic.py and private_file.py. For .ts files the overbroad assignment rule is
replaced by Babel-found literal spans (literal-mask-cli.ts). Model findings and every other
rule are kept. Final spans are verified against the parsed program, and anything that is
unsupported blocks. Nothing is dropped to make code compile. Offsets are code points.
"""
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CODE_SUFFIXES = (".ts",)
ASSIGNMENT_RULE = 1  # index of the key=value rule in private_file.RULES
TIMEOUT = 12


class UnsupportedCode(ValueError):
    """Code cannot be parsed or masked safely. Carries no source text."""


def is_code(path):
    return bool(path) and str(path).lower().endswith(CODE_SUFFIXES)


def rule_matches(text, rules, code_from=None):
    """Yield (rule index, span). From code_from on, the assignment rule is not applied."""
    for index, rule in enumerate(rules):
        for match in re.finditer(rule, text):
            span = match.span(1)
            if index == ASSIGNMENT_RULE and code_from is not None and span[0] >= code_from:
                continue
            # A match straddling the boundary is kept and later blocked by verify_document.
            yield index, span


def _run(request, root):
    try:
        result = subprocess.run(
            ["node", "--import", "tsx", "src/privacy/literal-mask-cli.ts"],
            cwd=root or ROOT, input=json.dumps(request), text=True, timeout=TIMEOUT,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True)
        return json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        # Raised outside the handler so no chained exception carries child output.
        failed = True
    if failed:
        raise UnsupportedCode("Unsupported or invalid TypeScript")


def _spans(value):
    if not isinstance(value, list) or not all(
            isinstance(s, list) and len(s) == 2 and all(type(v) is int for v in s) for s in value):
        raise UnsupportedCode("Malformed literal spans")
    return [tuple(s) for s in value]


def find(body, rules=(), root=None):
    """Secret literal spans, and the rule spans clipped to the literals they overlap."""
    reply = _run({"mode": "find", "text": body, "rules": [list(s) for s in rules]}, root)
    if not isinstance(reply, dict):
        raise UnsupportedCode("Malformed literal spans")
    return _spans(reply.get("spans")), _spans(reply.get("clipped"))


def literal_spans(body, root=None):
    return find(body, (), root)[0]


def collect(text, rules, body_start=0, root=None):
    """Findings for a .ts document whose parsed code starts at body_start.

    Returns (matched rule indexes, spans, whether literals were found). The task prefix keeps
    plain handling. In the body the assignment rule is replaced by literal spans and every
    other rule span is clipped to the literal it overlaps, so ordinary code around a match is
    not swallowed and not blocked. Spans are code points over the whole text."""
    indexes, spans, body_rules = set(), [], []
    for index, (start, end) in rule_matches(text, rules, body_start):
        indexes.add(index)
        if end <= body_start:
            spans.append((start, end))
            continue
        if start < body_start:
            spans.append((start, body_start))
            start = body_start
        body_rules.append((start - body_start, end - body_start))
    literals, clipped = find(text[body_start:], body_rules, root)
    spans.extend((s + body_start, e + body_start) for s, e in literals + clipped)
    return indexes, spans, bool(literals)


def verify(body, spans, root=None):
    verify_document(body, spans, root=root)


def verify_document(text, spans, body_start=0, root=None, *, required=None):
    """Check coverage in document coordinates, then verify code edits against the AST.

    The policy path supplies the original validated scan, including model, rule, prefix and
    literal findings. Standalone callers have no submitted scan, so recover literal findings.
    """
    if not (isinstance(spans, (list, tuple)) and type(body_start) is int
            and 0 <= body_start <= len(text)):
        raise UnsupportedCode("Invalid mask ranges")
    # Check in application order: sorting a bad reply here could let a later slice replay
    # previously masked text. A byte per code point also handles touching edits and wider masks.
    covered = bytearray(len(text))
    cursor = 0
    body_spans = []
    for span in spans:
        if not (isinstance(span, (list, tuple)) and len(span) == 2 and all(type(v) is int for v in span)
                and cursor <= span[0] < span[1] <= len(text)):
            raise UnsupportedCode("Invalid mask ranges")
        start, end = span
        covered[start:end] = b"\x01" * (end - start)
        cursor = end
        if end <= body_start:
            continue
        if start < body_start:
            raise UnsupportedCode("Span crosses into the code body")
        body_spans.append([start - body_start, end - body_start])

    body = text[body_start:]
    if required is None:
        required = ((s + body_start, e + body_start) for s, e in literal_spans(body, root))
    for start, end in required:
        if not 0 <= start < end <= len(text) or covered.find(b"\x00", start, end) != -1:
            raise UnsupportedCode("Mask does not cover original findings")

    reply = _run({"mode": "verify", "text": body, "spans": body_spans}, root)
    if reply != {"ok": True}:
        raise UnsupportedCode("Mask verification failed")
