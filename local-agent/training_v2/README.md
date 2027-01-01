# PII and secret detector retraining v2

Keep the data and weights private. This folder contains the original project data after cleanup, including sensitive examples. Extract to a new folder on a local drive. Leave space for Python, cached datasets and several model checkpoints. Initial setup downloads dependencies and microsoft/deberta-v3-xsmall. Training reads local data and has experiment reporting disabled.

## Windows with RTX 4060 Ti

Install 64-bit Python 3.12 with the py launcher and a CUDA 12.6 compatible NVIDIA driver. Double-click train_windows.bat. The launcher creates a virtual environment, checks CUDA, verifies data, runs a two-step smoke test, trains for three epochs, evaluates, and exports FP32. Keep the console open. If GPU memory runs out, run train_windows.bat --batch 2 --accum 16 in Command Prompt. To continue an interrupted full run, use train_windows.bat --resume. Use a clean extraction for independent experiments.

## Linux with NVIDIA GPU

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install torch==2.8.0 --index-url https://download.pytorch.org/whl/cu126
python -m pip install -r requirements.txt
python verify.py
python train_ner.py --smoke
python train_ner.py
python export_onnx.py
```

## Data and metrics

- The supplied splits are ready. Rebuild only if changing the source. Run python prepare.py /path/to/original/pii_secret_bundle followed by python encode.py and python verify.py. Remove the generated .cache_ner directory before training on changed data.
- Both previous files were pooled. Exact duplicate rows have their unique annotations combined. Conflicting overlaps were excluded. Normalized text groups (case and whitespace) stay together. Near-duplicates and repeated values across different documents can remain. Groups were stratified by their rarest entity or negative status using seed 42. The new test split is for fresh base-model training. Old models may have seen some of it.
- Counts are in splits.json. No synthetic copies were added. Weighted cross entropy sets each category's total positive token weight to one eleventh of the positive token count. B and I share a weight. Background stays at 1. See checkpoints/weights.json. This balances training contribution while keeping diverse documents and natural evaluation frequencies. It cannot add variety to rare categories.
- Token counts are in *_tokens.json. The tokenizer uses windows of up to 254 content tokens plus CLS and SEP. Boundaries move to keep entities intact where possible. Oversized secrets become multiple BIO segments. Token normalization can merge or skip annotations. Scores measure token-aligned entities per window, not complete secret protection or the combined regex and model pipeline.
- Selection uses validation macro F1. Read checkpoints/val_results.json and checkpoints/test_results.json for precision, recall, F1 and support for each category. Test only for final reporting. Small private-key sample counts make those estimates uncertain. Smoke outputs are for setup checks only.
- This run is deployed in ../pii_secret_bundle/onnx_fp32. Review errors on representative local files before replacing it. Back up local-agent/pii_secret_bundle/onnx_fp32, then copy the contents of checkpoints/onnx_fp32 into that folder. Restart the privacy worker after it expires. Keep the previous model until the replacement passes your own checks.
- Optional python export_onnx.py --int8 compares dynamic MatMul quantization with FP32 across validation. This can take a long time on CPU. A drop greater than two percentage points in any category's precision, recall or F1 rejects the candidate. Never automatically deploy the candidate. Inspect checkpoints/comparison.json and absolute scores.

## Files for the paper

| Topic | File |
| :--- | :--- |
| Dataset construction and split sizes | prepare.py, verify.py, splits.json, *_tokens.json |
| Data (private, not in Git) | train.jsonl, val.jsonl, test.jsonl |
| Model, loss and hyperparameters | train_ner.py, checkpoints/weights.json, checkpoints/best/training_args.bin |
| Exact package versions | environment-freeze.txt |
| Loss curve and per-epoch validation scores | checkpoints/trainer_state.json (log_history) |
| Per-window scores by category | checkpoints/val_results.json, checkpoints/test_results.json |
| Whole-document protection, ablation and latency | checkpoints/deployed_eval.json, evaluate_onnx.py, evaluate_gate.ts |
| Weights (private, not in Git) | checkpoints/best (PyTorch), ../pii_secret_bundle/onnx_fp32 (deployed ONNX) |
| End-to-end test | ../tests/privacy/live_stack_smoke.py |

Removed after checking file checksums: the Windows virtual environment, dataset cache, smoke run,
optimizer states and the epoch 2 checkpoint. The best checkpoint is the final one (step 28,869).

SHA-256 of the deployed model.onnx:
`a76340eeddf701b82b457feb65596df2547df8fbbaae32882b0ef9003c644454`

Reproduce the whole-document results from this folder (about an hour on a laptop CPU):
`../.venv/bin/python evaluate_onnx.py`
