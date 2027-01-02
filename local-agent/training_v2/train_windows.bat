@echo off
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe py -3.12 -m venv .venv
if not exist .venv\Scripts\python.exe goto fail
set "PY=.venv\Scripts\python.exe"
"%PY%" -m pip install torch==2.8.0 --index-url https://download.pytorch.org/whl/cu126 || goto fail
"%PY%" -m pip install -r requirements.txt || goto fail
"%PY%" -c "import torch; print(torch.cuda.get_device_name(0))" || goto fail
"%PY%" verify.py || goto fail
"%PY%" train_ner.py --smoke || goto fail
"%PY%" train_ner.py %* || goto fail
"%PY%" export_onnx.py || goto fail
echo Finished. Review checkpoints\test_results.json before deployment.
pause
exit /b 0
:fail
echo Stopped. Check the error above.
pause
exit /b 1
