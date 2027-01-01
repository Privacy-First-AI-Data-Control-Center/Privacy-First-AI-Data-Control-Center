#!/usr/bin/env bash
set -euo pipefail
d=$(realpath -e "${1:?APP_ROOT}/detector")
[[ -s $d/licenses/CPython.txt && -s $d/licenses/tokenizers-Apache-2.0.txt ]]
[[ -s $d/licenses/onnxruntime/LICENSE && -s $d/licenses/onnxruntime/ThirdPartyNotices.txt ]]
test -s "$d"/licenses/numpy-*.dist-info/licenses/LICENSE.txt
[[ -z $(find "$d" \( -type l -o -name __pycache__ -o -name '*.pyc' -o -name '.env*' \) -print -quit) ]]
[[ $(LC_ALL=C ls -A "$d/model") == $'config.json\nmodel.onnx\ntokenizer.json' ]]
env -i PATH=/usr/bin:/bin HOME=/nonexistent PFAI_MODEL_DIR="$d/model" \
 timeout 60 "$d/python/bin/python3" -I -B -u "$d/activity_scan.py" <<'INPUT' | python3 -I -B -c '
import json,sys
ready, clean, marked = map(json.loads, sys.stdin)
assert ready == {"ready":True}
assert clean["modelStatus"] == marked["modelStatus"] == "onnx"
assert clean["auditMaskCount"] == 0 and marked["auditMaskCount"] > 0
assert marked["modelCount"] > 0 and "EMAIL" in marked["modelCategories"]
print("Relocated ONNX detector: clean and sensitive fixtures passed")'
["print(2 + 2)"]
["Contact synthetic@example.invalid"]
INPUT
