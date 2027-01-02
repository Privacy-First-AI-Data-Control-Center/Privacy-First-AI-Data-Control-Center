#!/bin/sh
set -eu
umask 077
for key in /keys/admin /keys/password /keys/signing; do
    if [ ! -e "$key/value" ]; then
        od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$key/new"
        grep -Eq '^[a-f0-9]{64}$' "$key/new"
        chmod 444 "$key/new"
        mv "$key/new" "$key/value"
    fi
    grep -Eq '^[a-f0-9]{64}$' "$key/value"
done
