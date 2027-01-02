#!/bin/sh
# Sourced by the Postgres entrypoint on first initialization only.
APP_PASSWORD="$(cat /keys/password/value)" psql -v ON_ERROR_STOP=1 --username postgres --dbname privacy <<'SQL'
\getenv pw APP_PASSWORD
CREATE ROLE privacy LOGIN PASSWORD :'pw';
ALTER DATABASE privacy OWNER TO privacy;
SQL
