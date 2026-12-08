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
want 1 "no user_tenants table yet: a non-owner counts"
q 'ALTER TABLE users ADD deleted_at timestamptz; CREATE TABLE user_tenants (user_id int NOT NULL)'
want 0 "user_tenants without deleted_at yet (between the migrations): a user in no school does not count"
q 'INSERT INTO user_tenants VALUES (3)'
want 1 "user_tenants without deleted_at yet: a school member counts"
q 'DELETE FROM user_tenants; ALTER TABLE user_tenants ADD deleted_at timestamptz'
want 0 "a user in no school does not count"
q 'INSERT INTO user_tenants VALUES (3, NULL)'
want 1 "an active school member counts"
q 'UPDATE user_tenants SET deleted_at = now()'
want 0 "a removed membership does not count"
q 'UPDATE user_tenants SET deleted_at = NULL; UPDATE users SET deleted_at = now() WHERE id = 3'
want 0 "a deleted user does not count"
[ "$fails" = 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
