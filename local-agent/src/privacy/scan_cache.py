"""Bounded, memory-only cache of detection work (spans and labels), never of permission.

Entries are keyed by an HMAC under a per-session random key over the exact input bytes plus
workspace, input kind and model, tokenizer, parser and detector versions. Only complete,
validated scans are stored, as merged spans packed into 8 bytes each. Raw text and policy
decisions are never stored, so every request still goes to the managed policy. Entries vanish
on purge, expiry, clear or worker exit, and total memory is held under a global byte budget.
"""
import hashlib
import hmac
import json
import re
import secrets
import time
from array import array
from collections import OrderedDict
from itertools import chain

TTL = 900
MAX_SESSIONS = 32
MAX_ENTRIES = 64
# Distinct spans accepted from a detector, before merging. Real token spans never overlap
# each other, so a genuine scan stays far below the gate's own 65536 limit.
MAX_SPANS = 65536
MAX_LABELS = 32
# Byte budgets. A compact entry costs 8 bytes per merged span plus a fixed overhead, so a scan
# at the gate limit fits. A scan whose entry exceeds the session budget is never stored.
ENTRY_OVERHEAD = 256
MAX_SESSION_BYTES = 2 * 1024 * 1024
MAX_BYTES = 8 * 1024 * 1024
VERSION_FIELDS = ("model", "tokenizer", "parser", "detector")
LABEL = re.compile(r"[A-Z_]+")


def validate_scan(text, spans, labels):
    """Returns (merged spans, sorted labels), or raises ValueError.

    Spans that overlap or touch are merged exactly as the policy gate merges them.
    """
    labels = tuple(sorted(labels))
    seen = {}
    for span in spans:
        if not (isinstance(span, tuple) and len(span) == 2 and all(type(v) is int for v in span)
                and 0 <= span[0] < span[1] <= len(text)):
            raise ValueError("Invalid scan")
        seen[span] = None
    if len(seen) > MAX_SPANS or len(labels) > MAX_LABELS:
        raise ValueError("Invalid scan")
    if not all(isinstance(label, str) and LABEL.fullmatch(label) for label in labels):
        raise ValueError("Invalid scan")
    merged = []
    for start, end in sorted(seen):
        if merged and start <= merged[-1][1]:
            if end > merged[-1][1]:
                merged[-1] = (merged[-1][0], end)
        else:
            merged.append((start, end))
    return tuple(merged), labels


def version_key(versions):
    """Returns the four version strings, or None when the detector cannot be identified."""
    if not isinstance(versions, dict) or set(versions) != set(VERSION_FIELDS):
        return None
    values = tuple(versions[name] for name in VERSION_FIELDS)
    return values if all(isinstance(v, str) and v for v in values) else None


def _cost(entry):
    return ENTRY_OVERHEAD + len(entry["spans"]) * entry["spans"].itemsize


class _Session:
    def __init__(self, expires):
        self.expires = expires
        self.key = secrets.token_bytes(32)
        self.entries = OrderedDict()
        self.bytes = 0

    def evict_oldest(self):
        self.bytes -= _cost(self.entries.popitem(last=False)[1])

    def drop(self, digest):
        self.bytes -= _cost(self.entries.pop(digest))


class ScanCache:
    def __init__(self, clock=time.monotonic, ttl=TTL, max_sessions=MAX_SESSIONS, max_entries=MAX_ENTRIES,
                 max_bytes=MAX_BYTES, max_session_bytes=MAX_SESSION_BYTES):
        self.clock, self.ttl = clock, ttl
        self.max_sessions, self.max_entries = max_sessions, max_entries
        self.max_bytes, self.max_session_bytes = max_bytes, max_session_bytes
        self.sessions = {}

    @property
    def bytes(self):
        return sum(session.bytes for session in self.sessions.values())

    def expire(self):
        now = self.clock()
        for sid, session in list(self.sessions.items()):
            if now >= session.expires:
                del self.sessions[sid]

    def purge(self, sid):
        self.sessions.pop(sid, None)

    def clear(self):
        self.sessions.clear()

    def _session(self, sid):
        self.expire()
        if sid not in self.sessions:
            while len(self.sessions) >= self.max_sessions:
                del self.sessions[min(self.sessions, key=lambda s: self.sessions[s].expires)]
            self.sessions[sid] = _Session(self.clock() + self.ttl)
        return self.sessions[sid]

    def _store(self, session, digest, result):
        entry = {"spans": array("I", chain.from_iterable(result[0])), "labels": result[1]}
        cost = _cost(entry)
        if cost > self.max_session_bytes:
            return  # high cost: validated and sent to policy, but not kept
        session.entries[digest] = entry
        session.bytes += cost
        while len(session.entries) > self.max_entries or session.bytes > self.max_session_bytes:
            session.evict_oldest()
        while self.bytes > self.max_bytes:
            holder = min((s for s in self.sessions.values() if s.entries), key=lambda s: s.expires)
            holder.evict_oldest()

    def scan(self, sid, context, text, compute):
        """Returns validated (spans, labels). `compute()` runs only on a miss and is never retried."""
        session = self._session(sid)
        digest = hmac.digest(session.key, json.dumps(context).encode() + b"\0" + text.encode(),
                             hashlib.sha256)
        entry = session.entries.get(digest)
        if entry is not None:
            # Revalidate against the current text even on a hit.
            flat = entry["spans"]
            try:
                if len(flat) % 2:
                    raise ValueError("Invalid scan")
                result = validate_scan(text, zip(flat[0::2], flat[1::2]), entry["labels"])
            except ValueError:
                session.drop(digest)
                raise
            session.entries.move_to_end(digest)
            return list(result[0]), list(result[1])
        spans, labels = compute()
        result = validate_scan(text, spans, labels)
        self._store(session, digest, result)
        return list(result[0]), list(result[1])
