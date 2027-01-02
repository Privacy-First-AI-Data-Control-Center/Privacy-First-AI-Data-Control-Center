#!/usr/bin/env bash
# Stage only the Linux CPU inference path, never the development environment.
set -euo pipefail
[[ $# == 1 && -d $1 ]] || { echo 'usage: stage-model.sh APP_ROOT' >&2; exit 2; }
src=$(cd "$(dirname "$0")/.." && pwd -P)
python=$(realpath -e "$src/.venv/bin/python3")
"$python" -I -B -S - "$src" "$1" <<'PY'
import base64, csv, hashlib, shutil, sys
from pathlib import Path

src, app = map(Path, sys.argv[1:])
base = Path(sys.base_prefix)
if sys.version_info[:2] != (3, 12) or not base.match('cpython-3.12.*-linux-x86_64-gnu'):
    sys.exit('Expected local uv CPython 3.12 Linux x64')
root = app / 'detector'
root.mkdir()
lib = Path('lib/python3.12')
site = lib / 'site-packages'
notices = root / 'licenses'

def copy(path, dest):
    if path.is_symlink() or not path.is_file() or not path.stat().st_size and path.suffix != '.py':
        sys.exit(f'Invalid detector input: {path.name}')
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy(path, dest)

for name in ('activity_scan.py', 'private_file.py', 'code_profile.py'):
    copy(src / 'src/privacy' / name, root / name)
for name in ('config.json', 'model.onnx', 'tokenizer.json'):
    copy(src / 'pii_secret_bundle/onnx_fp32' / name, root / 'model' / name)
copy(Path(sys.executable), root / 'python/bin/python3')
copy(base / lib / 'LICENSE.txt', notices / 'CPython.txt')
for path in (base / lib).rglob('*'):
    rel = path.relative_to(base / lib)
    if rel.parts[0] in {'site-packages', 'ensurepip', 'idlelib', 'tkinter', 'turtledemo', 'venv'}:
        continue
    if path.suffix in {'.py', '.so'} and not path.name.startswith('_tkinter'):
        copy(path, root / 'python' / lib / rel)

# Use wheel inventories rather than copying entire package directories. Only
# the Python binding (not the separate C API library) is used by ORT.
wheels = src / '.venv' / site
for name in ('numpy', 'onnxruntime', 'tokenizers'):
    info, = wheels.glob(name + '-*.dist-info')
    copy(info / 'METADATA', notices / info.name / 'METADATA')
    with (info / 'RECORD').open(newline='') as f:
        for filename, digest, _ in csv.reader(f):
            rel = Path(filename)
            if rel.is_absolute() or '..' in rel.parts or 'tests' in rel.parts:
                continue
            if filename.startswith(info.name + '/licenses/') or filename in {
                    'onnxruntime/LICENSE', 'onnxruntime/ThirdPartyNotices.txt'}:
                dest = notices / rel
            elif (rel.parts[0] in {'numpy', 'numpy.libs', 'tokenizers'} or
                  filename == 'onnxruntime/__init__.py' or filename.startswith('onnxruntime/capi/')):
                if rel.suffix not in {'.py', '.so'} and not (rel.parts[0] == 'numpy.libs' and '.so.' in rel.name):
                    continue
                dest = root / 'python' / site / rel
            else:
                continue
            path = wheels / rel
            if path.is_symlink() or not path.resolve().is_relative_to(wheels):
                sys.exit('Invalid wheel path')
            actual = hashlib.sha256(path.read_bytes()).digest()
            if digest != 'sha256=' + base64.urlsafe_b64encode(actual).decode().rstrip('='):
                sys.exit(f'Wheel integrity failure: {rel}')
            copy(path, dest)
copy(Path('/usr/share/common-licenses/Apache-2.0'), notices / 'tokenizers-Apache-2.0.txt')
PY
