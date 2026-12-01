#!/usr/bin/env bash
# deploy.yml's `school_users_sql` against a real Postgres: platform owners are not school users,
# so a database holding only them lets the login smoke be skipped (tasks/smoke-gate.yml).
# Needs Docker. Run: bash infra/ansible/test/smoke-users-sql.infra.test.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
image=$(grep -oE 'postgres:[^ ]+@sha256:[0-9a-f]{64}' "$here/../../../docker-compose.yml" | head -1)
[ -n "$image" ] || { echo "FAIL no postgres image in docker-compose.yml"; exit 1; }
# The folded block under the key: every line indented deeper than the key.
sql=$(awk '/^    school_users_sql: >-$/ { on = 1; next } on && !/^      / { exit } on' "$here/../deploy.yml")
[ -n "$sql" ] || { echo "FAIL school_users_sql not found in deploy.yml"; exit 1; }
name="smoke-users-sql-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$name" -e POSTGRES_PASSWORD=test "$image" >/dev/null
for _ in $(seq 60); do docker exec "$name" pg_isready -q -h 127.0.0.1 -U postgres && break; sleep 1; done
q() { docker exec "$name" psql -U postgres -v ON_ERROR_STOP=1 -tAqc "$1"; }
fails=0
want() { # <count> <label>
  local got
  got=$(q "$sql")
  if [ "$got" = "$1" ]; then echo "ok $2"; else echo "FAIL $2 (wanted $1, got $got)"; fails=$((fails + 1)); fi
}
want 0 "no users table"
q 'CREATE TABLE users (id int PRIMARY KEY); INSERT INTO users VALUES (1), (2)'
want 2 "no platform_admins table yet (the count before the migration): every user counts"
q 'CREATE TABLE platform_admins (user_id int NOT NULL); INSERT INTO platform_admins VALUES (1), (2)'
want 0 "platform owners only"
q 'INSERT INTO users VALUES (3)'
want 1 "a school user counts"
[ "$fails" = 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
