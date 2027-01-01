#!/bin/bash
set -eu
cd "$(dirname "$0")"
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
for origin in http://public.example https://example.org/path https://user@example.org https://example.org?secret; do
  if bash build.sh "$origin" "$t/runtime" "$t/out" >"$t/log" 2>&1; then exit 1; fi
  grep -q 'invalid origin' "$t/log" || { printf 'Expected invalid origin rejection: '; cat "$t/log"; exit 1; }
done
for origin in http://127.0.0.1:5173 https://example.org; do
  if bash build.sh "$origin" "$t/runtime" "$t" >"$t/log" 2>&1; then exit 1; fi
  grep -q 'output already exists' "$t/log"
done
if bash build.sh https://example.org "$t" "$t/out" --unknown >"$t/log" 2>&1; then exit 1; fi
grep -q 'usage:.*--linux-only' "$t/log" || { echo 'missing target validation'; exit 1; }
printf 'origin, target and overwrite guards passed\n'
