# Restore the Ubuntu CPU detector

Install Git LFS and Python 3.12 with venv support. From the repository root on `dev`:

```bash
git lfs install --local
git lfs pull --include="local-agent/pii_secret_bundle/onnx_fp32/model.onnx"
cd local-agent
(cd pii_secret_bundle/onnx_fp32 && sha256sum -c SHA256SUMS)
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements-privacy.txt
npm ci
npm run build
npm test -- --no-file-parallelism
```

A pointer alone cannot run inference. Check all seven files before testing. Use the release instructions for packaging; they require a relocatable uv Python runtime. `release/start-vault.sh` is the original 1.5.0 upgrade helper for the matching checksummed Debian package, not a generic installer. Local keys, private vault data, credentials, device pairing and databases are intentionally not part of this repository.
