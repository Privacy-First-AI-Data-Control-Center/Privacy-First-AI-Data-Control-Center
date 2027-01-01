"""Demo A: field-list contract. No AI, no detection model.

Raw bytes are parsed by a trusted reader (json.loads with object_pairs_hook) before anything else can see
them. Exactly one approved constant object may leave, to an approved loopback destination, or nothing leaves.
Input values never reach the output; denial and failure reasons are fixed codes, never values or exception text.
"""
import http.client
import json
from dataclasses import dataclass
from typing import Callable, Optional

MAX_BYTES = 64 * 1024
MAX_TEXT = 256
MAX_DEPTH = 4  # the contract is a flat object; anything deeper is denied before the decoder runs
FIELDS = frozenset(("port", "email", "password"))

APPROVED_HOST = "127.0.0.1"
APPROVED_PATH = "/explain"
# Built only from constants; nothing parsed from the request is ever interpolated.
OUTPUT = b'{"task":"explain_fields","fields":["port","email","password"]}'
HEADERS = {"Content-Type": "application/json", "Connection": "close"}
TIMEOUT_SECONDS = 5


class Denied(ValueError):
    """Fixed-code denial. The message is always a constant reason code."""


def _unique(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise Denied("duplicate_key")
        obj[key] = value
    return obj


def _reject_nonfinite(_):
    raise Denied("nonfinite_number")


def decode(raw):
    """Strict UTF-8, duplicate keys and NaN/Infinity rejected inside the decoder. Nesting is bounded by the
    64 KiB input cap plus the interpreter recursion limit; RecursionError is a denial like ValueError."""
    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=_unique, parse_constant=_reject_nonfinite)
    except Denied:
        raise
    except (ValueError, RecursionError):
        pass  # raise below, outside the handler, so no chained error (which holds the input) is attached
    raise Denied("invalid_json")


def _check_depth(raw):
    """String-aware bracket count on the raw bytes, so the cap does not depend on the recursion limit."""
    depth = 0
    in_string = escaped = False
    for byte in raw:
        if in_string:
            if escaped:
                escaped = False
            elif byte == 0x5C:
                escaped = True
            elif byte == 0x22:
                in_string = False
        elif byte == 0x22:
            in_string = True
        elif byte in (0x5B, 0x7B):
            depth += 1
            if depth > MAX_DEPTH:
                raise Denied("too_deep")
        elif byte in (0x5D, 0x7D):
            depth -= 1


def _bounded_text(value):
    return type(value) is str and 1 <= len(value) <= MAX_TEXT


def parse_request(raw):
    """Return the validated dict or raise Denied (a ValueError). Never echoes input."""
    if type(raw) is not bytes:
        raise Denied("not_bytes")
    if len(raw) > MAX_BYTES:
        raise Denied("too_large")
    _check_depth(raw)
    obj = decode(raw)
    if type(obj) is not dict:
        raise Denied("not_object")
    if set(obj) != FIELDS:
        raise Denied("wrong_fields")
    port = obj["port"]
    if type(port) is not int or not 1 <= port <= 65535:
        raise Denied("bad_port")
    if not _bounded_text(obj["email"]) or not _bounded_text(obj["password"]):
        raise Denied("bad_text")
    return obj


@dataclass(frozen=True)
class Result:
    sent: bool
    ok: bool
    reason: str
    status: Optional[int] = None


def _approved(dest, approved_ports):
    if type(dest) is not tuple or len(dest) != 2:
        return False
    host, port = dest
    if host != APPROVED_HOST or type(port) is not int or not 1 <= port <= 65535:
        return False
    return approved_ports is None or port in approved_ports


def run(raw, dest, detect: Optional[Callable] = None, approved_ports=None):
    """Validate, then send OUTPUT once to dest=(host, port). No redirects, no retries.
    approved_ports (caller-supplied) restricts the loopback port; None allows any loopback port."""
    try:
        obj = parse_request(raw)
    except Denied as err:
        return Result(False, False, str(err))
    try:
        if detect is not None and detect(dict(obj)):
            return Result(False, False, "detected")
    except Exception:
        return Result(False, False, "detector_failed")
    if not _approved(dest, approved_ports):
        return Result(False, False, "destination_not_approved")

    conn = http.client.HTTPConnection(APPROVED_HOST, dest[1], timeout=TIMEOUT_SECONDS)
    try:
        conn.request("POST", APPROVED_PATH, body=OUTPUT, headers=HEADERS)
        status = conn.getresponse().status
    except (OSError, http.client.HTTPException):
        return Result(True, False, "send_failed")
    finally:
        conn.close()
    if 300 <= status < 400:
        return Result(True, False, "redirect_rejected", status)
    if 200 <= status < 300:
        return Result(True, True, "ok", status)
    return Result(True, False, "server_rejected", status)
