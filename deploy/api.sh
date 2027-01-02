#!/bin/sh
set -eu
password=$(cat /keys/password/value)
JWT_SECRET=$(cat /keys/signing/value)
export JWT_SECRET DATABASE_URL="postgresql://privacy:${password}@db:5432/privacy"
exec node dist/main.js
