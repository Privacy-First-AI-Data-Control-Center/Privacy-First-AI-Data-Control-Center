"""Ephemeral per-session vault. Only encrypted values survive between events."""
import hashlib
import hmac
import re
import secrets
import time
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

TOKEN = re.compile(r"\[\[PRIVATE_[0-9a-f]{32}\]\]")
TTL = 900
MAX_VALUES = 2048
MAX_BYTES = 512 * 1024
MAX_SESSIONS = 32


class Session:
    def __init__(self, now):
        self.expires = now + TTL
        self.cipher = AESGCM(AESGCM.generate_key(bit_length=256))
        self.index_key = secrets.token_bytes(32)
        self.values = {}
        self.size = 0
        self.reads = {}

    def put(self, value):
        raw = value.encode()
        tag = hmac.digest(self.index_key, raw, hashlib.sha256)[:16].hex()
        token = f"[[PRIVATE_{tag}]]"
        if token not in self.values:
            if len(self.values) >= MAX_VALUES or self.size + len(raw) > MAX_BYTES:
                raise ValueError("Vault capacity")
            nonce = secrets.token_bytes(12)
            self.values[token] = nonce + self.cipher.encrypt(nonce, raw, token.encode())
            self.size += len(raw)
        return token

    def restore(self, message):
        remaining = MAX_BYTES

        def lookup(match):
            nonlocal remaining
            item = self.values.get(match[0])
            if item is None:
                return match[0]
            remaining -= len(item)
            if remaining < 0:
                raise ValueError("Reply limit")
            return self.cipher.decrypt(item[:12], item[12:], match[0].encode()).decode()
        return TOKEN.sub(lookup, message)

    def reveal(self, token):
        """Decrypt exactly one token. Only the trusted viewer calls this, never a hook."""
        item = self.values.get(token)
        if item is None:
            return None
        return self.cipher.decrypt(item[:12], item[12:], token.encode()).decode()


class Vault:
    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.sessions = {}

    def expire(self):
        now = self.clock()
        for sid, session in list(self.sessions.items()):
            if now >= session.expires:
                del self.sessions[sid]

    def get(self, sid, create=False):
        self.expire()
        if not isinstance(sid, str) or not 1 <= len(sid) <= 256:
            raise ValueError("Missing session")
        if create and sid not in self.sessions:
            if len(self.sessions) >= MAX_SESSIONS:
                raise ValueError("Session limit")
            self.sessions[sid] = Session(self.clock())
        return self.sessions.get(sid)

    def find(self, token):
        """The live session that issued this token, or None once it expired or ended."""
        self.expire()
        return next((s for s in self.sessions.values() if token in s.values), None)

    def close(self, sid):
        self.sessions.pop(sid, None)
