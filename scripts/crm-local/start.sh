#!/usr/bin/env bash
# Disposable local backend for the Sales pipeline (Home → Admin → Sales & support).
# The production schema baseline, every migration in this checkout, two fabricated leads and
# eight test accounts. Modelled on scripts/product-local, without its greenhouse seed.
#
#   scripts/crm-local/start.sh     # start (or restart) and seed
#   scripts/crm-local/stop.sh
#
# Own project id and ports (API 56521, DB 56522), so no other local Supabase stack is touched.
# Nothing here talks to a hosted project or sends mail. Account passwords are generated per run
# and written outside the repository (see the summary at the end).
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
work_root="${EXACTH2O_CRM_LOCAL_DIR:-${TMPDIR:-/tmp}/exacth2o-crm-local}"
baseline_version="20260724210000"
api_port=56521
db_port=56522
portal_port=4760
db_url="postgresql://postgres:postgres@127.0.0.1:${db_port}/postgres"

mkdir -p "$work_root/supabase/migrations"
find "$work_root/supabase/migrations" -maxdepth 1 -name '*.sql' -delete
cp "$repo_root/supabase/baseline/${baseline_version}_public_schema.sql" \
  "$work_root/supabase/migrations/${baseline_version}_public_schema.sql"
while IFS= read -r migration; do
  cp "$migration" "$work_root/supabase/migrations/"
done < <(
  find "$repo_root/supabase/migrations" -maxdepth 1 -type f -name '*.sql' | sort |
    awk -v cutoff="$baseline_version" '{ f=$0; sub(/^.*\//, "", f); v=f; sub(/_.*/, "", v); if (v > cutoff) print $0 }'
)
# Same prerequisite the baseline proof seeds: the four Walker admins the September grant expects.
cp "$repo_root/scripts/fixtures/walker-admin-grant.sql" \
  "$work_root/supabase/migrations/20260901212959_walker_admin_test_fixture.sql"
# The same Walker commissioning prerequisite the baseline proof reproduces (see the file).
cp "$repo_root/scripts/fixtures/walker-portal-access-commissioned.sql" \
  "$work_root/supabase/migrations/20261207001959_walker_portal_access_test_fixture.sql"

sed 's/project_id = ".*"/project_id = "exacth2o-crm-local"/' "$repo_root/supabase/config.toml" > "$work_root/supabase/config.toml"
cat >> "$work_root/supabase/config.toml" <<CONFIG

[api]
port = ${api_port}

[db]
port = ${db_port}
shadow_port = 56520

[db.pooler]
port = 56529

[studio]
port = 56523

[inbucket]
port = 56524

[analytics]
port = 56527

[auth]
site_url = "http://127.0.0.1:${portal_port}"
additional_redirect_urls = ["http://127.0.0.1:${portal_port}"]

[auth.email]
enable_confirmations = false
CONFIG

supabase stop --workdir "$work_root" --no-backup >/dev/null 2>&1 || true
supabase start --workdir "$work_root" -x studio,imgproxy,edge-runtime,logflare,vector,supavisor,storage-api >/dev/null

eval "$(supabase status --workdir "$work_root" -o env | sed 's/^/export /')"
anon_key="${ANON_KEY:?}"
service_key="${SERVICE_ROLE_KEY:?}"
api_url="http://127.0.0.1:${api_port}"

accounts_file="$work_root/accounts.env"
: > "$accounts_file"
chmod 600 "$accounts_file"
create_user() {
  local key="$1" email="$2" password
  password="local-$(openssl rand -hex 12)"
  curl -sS -o /dev/null -X POST "$api_url/auth/v1/admin/users" \
    -H "apikey: $service_key" -H "Authorization: Bearer $service_key" -H "Content-Type: application/json" \
    -d "{\"email\":\"$email\",\"password\":\"$password\",\"email_confirm\":true}"
  printf '%s_EMAIL=%s\n%s_PASSWORD=%s\n' "$key" "$email" "$key" "$password" >> "$accounts_file"
}
# Four approved sales staff, then the accounts that must be refused.
create_user EJ ej@crm-local.invalid
create_user BERKLEY berkley@crm-local.invalid
create_user BINOD binod@crm-local.invalid
create_user JAKE jake@crm-local.invalid
create_user UNLISTED_ADMIN unlisted-admin@crm-local.invalid
create_user RESEARCHER researcher@crm-local.invalid
create_user VIEWER viewer@crm-local.invalid
create_user OTHER other-project@crm-local.invalid

psql "$db_url" -v ON_ERROR_STOP=1 -q -1 -f "$repo_root/scripts/crm-local/seed.sql"

cat > "$repo_root/research-portal/.env.crmlocal.local" <<ENV
VITE_SUPABASE_URL=${api_url}
VITE_SUPABASE_ANON_KEY=${anon_key}
ENV
printf 'API_URL=%s\nANON_KEY=%s\nSERVICE_ROLE_KEY=%s\nDB_URL=%s\n' "$api_url" "$anon_key" "$service_key" "$db_url" >> "$accounts_file"

cat <<SUMMARY
Local sales pipeline backend ready.
  API:       $api_url   (database $db_url)
  Accounts:  $accounts_file
             ej, berkley, binod, jake: approved sales staff on the greenhouse project
             unlisted-admin, researcher, viewer: same project, not on the sales roster
             other-project: approved staff on a second project only
  Portal:    cd research-portal && npx vite --mode crmlocal --host 127.0.0.1 --port ${portal_port} --strictPort
             then open http://127.0.0.1:${portal_port}/?view=support
  Reseed:    psql "$db_url" -1 -f scripts/crm-local/seed.sql
SUMMARY
