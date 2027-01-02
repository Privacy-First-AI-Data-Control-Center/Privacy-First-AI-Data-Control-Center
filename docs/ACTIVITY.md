# Privacy First Agent 1.2.0 — local Ubuntu activity

Use the unsigned Ubuntu x64 `.deb` on the computer hosting the Control Center at http://127.0.0.1:8080. Quit the old agent from its tray before upgrading. Open the package in the software installer, install it, then open Privacy First Agent. Unlock the login keyring. If asked, choose Connect → Use this browser, sign in and confirm the matching phrase. Keep your existing pairing if it still works.

1. Choose **Sync now**. Check that the right workspace is shown, policy is applied, the detector is available and the queue drains.
2. Select supported tools, preview setup and configure only those you want to monitor. Restart those tools and review any hook permissions. Only events provided by configured hooks are visible, not all computer activity or chats. A test of the bridge does not establish that a client obeys it.
3. Open **Overview → Recent privacy activity**. Use **All activity** for older events and details. The dashboard refreshes while visible. If offline, wait for the agent to reconnect and sync. Older events cannot be rescanned because the original input was not collected.

**What was masked?** Model findings show merged spans and the categories detected by the local ONNX model. Rules are separate detections. Audit masks count merged replacements in a temporary local copy, discarded immediately; overlapping detections need not equal the mask count. Repeated pre/post hooks are separate observations. This does not rewrite an AI client's input. A file path in a Read request is not the contents of that file. The agent never opens a referenced file for this scan.

**What was done?** Check the operation, phase, decision and enforcement request together. A denial request is not proof that a tool stopped. Blocking a sensitive file requires a matching active policy, a synced device and a denial-capable integration. Post events depend on the client. Failed, skipped, rules-only and unreported scans are not a clean result. If scanning fails, managed pre-action checks request denial on capable hooks. Try Repair and check detector status before retrying.

The encrypted local queue synchronizes safe event attributes to the workspace database, not original secrets, prompts, file contents, commands or paths. An old desktop package does not gain the ONNX model from a dashboard update. This release's packaged model is Linux-only, and the loopback server is not a different PC or phone's address.
