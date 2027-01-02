#!/usr/bin/env bash
# Development loopback only. Creates synthetic accounts on the development stack.
set -eu -o pipefail
umask 077
root=$(cd "$(dirname "$0")/../.." && pwd -P)
release=$(realpath -e "${1:?release directory}")
(cd "$release" && sha256sum -c SHA256SUMS)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -xzf "$release"/PrivacyFirstAgent-*-Ubuntu-x64.tar.gz -C "$work" privacy-first-agent/resources/app
export PFAI_TEST_BUNDLE="$work/privacy-first-agent/resources/app"
node -e 'if(require(process.env.PFAI_TEST_BUNDLE+"/desktop/release-config.json").origin!=="http://127.0.0.1:8080") process.exit(1)'
BROWSER_BUS="$DBUS_SESSION_BUS_ADDRESS" PFAI_ISOLATED_BUS=yes dbus-run-session -- node "$root/backend/test/mobile.smoke.mjs" --stack
