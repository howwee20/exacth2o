# Local sales pipeline backend

A disposable Supabase stack for the Sales pipeline (Home → Admin → Sales & support), on its own
project id and ports. Synthetic accounts and leads only. It never talks to a hosted project and
has no email provider, so nothing can be sent.

```bash
EXACTH2O_CRM_LOCAL_DIR=<dir> scripts/crm-local/start.sh        # restore, migrate, seed
cd research-portal && npx vite --mode crmlocal --host 127.0.0.1 --port 4760 --strictPort
```

The website quote form test also needs the real `submit-quote` function served beside the stack:

```bash
mkdir -p <dir>/supabase/functions
cp -R supabase/functions/_shared supabase/functions/submit-quote <dir>/supabase/functions/
printf 'PUBLIC_INTAKE_PROJECT_ID=22222222-2222-4222-8222-222222222222\nPUBLIC_FORM_RATE_LIMIT_SALT=%s\nQUOTE_NOTIFY_EMAILS=\n' "$(openssl rand -hex 32)" > <dir>/functions.env
supabase functions serve submit-quote --workdir <dir> --env-file <dir>/functions.env --no-verify-jwt
```

No recipients and no provider key are set, so the function saves each request and records that
its notification was not sent.

```bash
cd research-portal
EXACTH2O_CRM_LOCAL_ACCOUNTS=<dir>/accounts.env npx playwright test -c playwright.crm-local.config.ts
psql postgresql://postgres:postgres@127.0.0.1:56522/postgres -v ON_ERROR_STOP=1 -f ../supabase/tests/crm_pipeline.sql
scripts/crm-local/stop.sh
```

The restore uses the same two fixtures as `scripts/verify-database-baseline.sh`
(`scripts/fixtures/`). Neither is a repository migration.
