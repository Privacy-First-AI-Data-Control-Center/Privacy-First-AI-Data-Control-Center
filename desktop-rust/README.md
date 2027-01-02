# Privacy First native preview

From `desktop-rust` with Rust and cached dependencies:

```sh
export CARGO_TARGET_DIR="$HERMES_HOME/cache/scratch/privacy-native-target" CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0
cargo test --offline --locked
cargo run --offline --locked -- --check
cargo run --offline --locked
```

Setup (Alt+1) checks server and database readiness in the background. Diagnostics (Alt+2) shows the current preview's capabilities. Use the theme controls for system, light or dark. Closing exits the preview. No protection is active.

The default server is `http://127.0.0.1:8080` on this machine only. For an approved server, set `PFAI_DESKTOP_ORIGIN` at **build time** to its canonical HTTPS origin without trailing slash, paths or credentials. No runtime server override. Do not distribute this preview.

Linux requires libsecret-1.so.0 and an unlocked default Secret Service collection. On a disposable stack only, run one instance. Connect checks for a stored identity before requesting pairing. Choose Use this browser, verify the computer, phrase and workspace, then approve. Keep the window open until storage is confirmed. Stop waiting drops the local session, not a server revocation. A saved identity does not establish current authorization or active protection. No disconnect UI yet. Other platforms have no Connect control.

`bash tests/keychain.sh` uses dbus-run-session, gnome-keyring-daemon and a fresh temporary home for synthetic credential and loopback pairing checks. Do not run ignored tests directly. See PROGRESS.md for evidence and limitations.
