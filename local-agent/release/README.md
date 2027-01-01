# Electron x64 cross-build (unsigned)

From the repository root, on Ubuntu with Node 22.23.4/npm, installed local-agent build dependencies, NSIS 3, 7z, unzip, GNU tar, gzip, xz, desktop-file-utils and dpkg-deb with zstd support:

```bash
p="$HOME/privacy-build-tools"
origin=http://127.0.0.1:5173
out="$p/rehearsal"  # must not exist; choose a NEW directory for every build
bash local-agent/release/test.sh
bash local-agent/release/build.sh "$origin" "$p/runtime" "$out"
bash local-agent/release/verify.sh "$out" "$origin"
```

Use a canonical HTTPS origin without trailing slash, credentials, query or path for distribution. Loopback HTTP is a development exception only, not phone connectivity. Freeze source edits and bump desktop/package.json before a release. The builder stages TypeScript outside the checkout, installs both locked production trees with scripts disabled (npm registry access needed unless cached), and writes only new versioned EXE, deb, portable tar.gz and SHA256SUMS outputs. No installers are run. Hashes detect corruption, not publisher identity. Sign and regenerate checksums before publishing.

Inputs: `runtime/electron-v45.8.3-{linux,win32}-x64.zip`; relative to `product/`, `../ubuntu-build/node.tar.xz` and `../win-build/payload/{node.exe,NODE-LICENSE.txt}` from the preview builders (override with absolute `LINUX_NODE` file and `WIN_PAYLOAD` directory). Uses installed makensis or sibling `../win-build/tools/usr/{bin,share/nsis}`. The scripts reuse the preview Node pins, per-user NSIS layout, Ubuntu control and launcher metadata, but not preview launchers or pairing prompts. Only the listed runtime inputs are taken from prior builds.

Verify only trusted local builds. Verification extracts without installing, checks package layout, checksums, bundled dependencies, sandbox permissions, cross-platform source parity and uses a disposable D-Bus session, GNOME keyring and HOME for the actual packaged Linux worker. Requires `dbus-run-session`, `gnome-keyring-daemon`, `python3-gi`, `gir1.2-secret-1`. This is not a GUI, real Windows, installer lifecycle, live pairing or tool-enforcement test.

## Native acceptance (disposable users only)

- Windows x64: run Setup as the intended user. Launch via Start. Check Connect, tray, close/reopen, login opt-in and reboot. Install a newer version; verify the same device, queue and unrelated hooks remain. Uninstall via Settings; confirm disconnect restores owned changes and a failed disconnect blocks removal. Check dashboard revocation separately. Do not upgrade a running legacy terminal preview.
- Ubuntu amd64: install the deb via Software Install with an unlocked login keyring. Launch Privacy First Agent. Repeat the above checks. Before upgrade, each user must quit via the tray or `/opt/privacy-first-agent/start --quit`. Before removal, each user must run `/opt/privacy-first-agent/start --disconnect` successfully **as themselves** or disconnect and quit via UI. The package guard checks visible running processes; it cannot inspect other users' private keyrings or guarantee cleanup of offline accounts. Never run user cleanup from a root maintainer script.
- Portable: extract into a stable private directory, use `privacy-first-agent/start`. Same desktop libraries and Secret Service as deb required, plus working unprivileged Chromium sandbox support. If host restrictions prevent sandbox startup use the deb; never disable the sandbox. Quit before replacing in place, disconnect successfully before deleting. Do not run portable and installed builds together.