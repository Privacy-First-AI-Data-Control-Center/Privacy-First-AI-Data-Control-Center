# Protection modes — development build

Use **Policies** on the dashboard to set a workspace default and minimum, or select a device and tool override. Use the connected desktop settings or tray for device preferences. A pending request is not enforcement: wait for the matching device acknowledgement. Temporary changes expire; an administrator minimum still applies.

For the selective Antigravity project hook, Normal and Moderate support bounded, filtered directory discovery. Moderate hides top-level home files. Strict confines discovery to the approved workspace. Discovery does not grant access to file contents. In Moderate, the owner can confirm **Allow computer reads** or `privacy-project computer` once for filtered file discovery and scanned reads across Home and eligible drives. This persists across restarts, pauses outside Moderate and is revoked by `privacy-project off`. Alternatively, Normal and Moderate support a single session project via the picker or `privacy-project .` (see AGY-LOCAL-CONTROLS.md). Use a simple directory listing or `find . -maxdepth 3 -type d` in a supported location. Supported combinations of `ls` and `find` are parsed locally; arbitrary pipelines and unrestricted searches are not supported. The hook supplies a filtered snapshot instead of executing the requested search. The legacy Antigravity pre-tool bridge requires connected/protocol.mjs and denies unavailable or malformed inspection responses.

## Candidate checks

From local-agent: `npm test -- --no-file-parallelism mode-discovery protection-runtime connected-policy` (36); `node --test desktop/tests/{legacy-bridge,protection,shell}.test.mjs` (7, Bash). From frontend: `npm test -- --no-file-parallelism protection.test.tsx` (4). From backend: `npm test -- --no-file-parallelism protection.spec` (5). These are synthetic checks, not proof of installed client behavior.

Before rollout: exercise migration 1900000000003 on disposable PostgreSQL, verify the packaged agent, dashboard-to-device acknowledgement, temporary expiry and real client behavior with synthetic folders. Do not replace the running installation or change existing workspace policy during verification.
