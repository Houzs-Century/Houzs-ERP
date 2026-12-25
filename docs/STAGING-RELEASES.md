# Staging Releases — runbook

Backend changes that touch the schema, bind a new R2/AE/KV resource, or carry
risk get verified on STAGING first, then promoted to prod. This runbook
covers the staging path; prod stays as today (push-to-`main` → `deploy.yml`).

## Topology

| | Prod | Staging |
|---|---|---|
| Worker name | `autocount-sync-api` | `autocount-sync-api-staging` |
| Wrangler env block | root config | `[env.staging]` in `backend/wrangler.toml` |
| Hyperdrive | prod (id in root) | staging (id in `[env.staging.hyperdrive]`) |
| Supabase project | prod | minnapsemfzjmtvnnvdd (per wrangler comment) |
| R2 buckets | `houzs-erp` (POD_BUCKET / SO_ITEM_PHOTOS / PUBLIC_ASSETS, key-prefixed) | same — `houzs-erp` reused, key prefixes isolate |
| Crons | enabled | `crons = []` (must never run prod jobs) |
| Deploy workflow | `.github/workflows/deploy.yml` (push to `main`) | `.github/workflows/deploy-staging.yml` (push to `main` or `staging`) |
| GitHub Environment | `Production` | `Staging` |

## Release order on production

- The screens wait for the server (`screens-gate` in `deploy.yml`). They publish
  when the server release succeeded or there was nothing to release. If the
  server was not released, the run is red, the screens stay as they were and an
  issue is opened.
- Urgent screen fix while the server cannot be released: Actions → Deploy → Run
  workflow → tick **Publish the screens even if the server release fails**. The
  run stays on record with a warning saying this was chosen. UNTESTED: this
  choice has not been used in a real run.
- The till (`deploy-pos.yml`) waits up to 45 minutes for the live `/health` to
  show the server is released, then publishes; past that the run is red and
  nothing changes. Run it again after the server is out. Its manual run has the
  same urgent choice. UNTESTED: neither has run for real yet.

## Going back after a bad release

UNTESTED: nobody has tried this whole procedure; each step below says so where
it applies. Do the steps in order.

1. **Tell the owner first**: what staff see, since when, and which part (screens,
   server or till). The owner decides whether to go back or fix forward, and
   whether staff are told. Ask everyone to merge nothing into `main` until it is over:
   any merge releases `main` again.
2. **Pause the watchdog**, or it republishes `main` within about 15 minutes of a
   server roll-back. GitHub → Settings → Secrets and variables → Actions →
   Variables → `DEPLOY_WATCHDOG_PAUSE_UNTIL`, a time with a zone, for example
   `2026-01-31T18:00+08:00`. At most 24 hours count; an unreadable value does not
   pause. Then run "Deploy watchdog" once by hand and read that it says it is
   paused. UNTESTED in a real run.
3. **Screens**: Cloudflare dashboard → Workers & Pages → `houzs-erp` →
   Deployments → the last good one → Rollback to this deployment. UNTESTED.
4. **Server**: Cloudflare dashboard → Workers & Pages → `autocount-sync-api` →
   Deployments → the last good version → Rollback. Pick it by time: one release
   can list two versions (the code, then its secrets), so "the previous one" may
   still be the bad code. Then open `/health` and check that `sha` is the commit
   you meant. UNTESTED.
5. **Till**: the same as the screens, in the Pages project `houzs-pos`. UNTESTED.
6. **Make it stick**: revert the bad change on `main` with a pull request. The
   pipeline then releases the older code the normal way and replaces the
   dashboard roll-back. Until that is merged, do not run Deploy or Deploy POS by
   hand. UNTESTED as a recovery.
7. Clear the pause variable, check the watchdog's next run is green, and tell
   the owner what is back and what is still wrong. UNTESTED.

Going back does **not** undo:

- a database change (a migration stays applied; repair it with a new one, and do
  not revert the migration file);
- a repair or import script that already ran;
- mail or messages already sent, and anything already written to AutoCount;
- records staff created or changed while the bad version was live.

Old server code must still work on the newer database. If it cannot, fix forward.

## One-time setup (per repo)

The staging workflow needs these GitHub secrets / vars. Add at
**Settings → Secrets and variables → Actions** (and scope to the `Staging`
GitHub Environment if you want to gate them behind reviewers later).

### Secrets

| Name | What |
|---|---|
| `STAGING_DATABASE_URL` | Direct connection string for the **staging** Supabase. Format: `postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require` — same shape as prod's `DATABASE_URL`, different project. Used by `pg-migrate.mjs` in the staging job. **Never reuse the prod URL.** |
| `CLOUDFLARE_API_TOKEN` | Already in repo as prod's deploy token; reused for staging (same Cloudflare account, same `wrangler deploy` action). If you'd rather isolate, add `CLOUDFLARE_API_TOKEN_STAGING` and swap the reference in `deploy-staging.yml`. |
| `CLOUDFLARE_ACCOUNT_ID` | Already in repo; reused. |

### Repo variables (optional)

| Name | What | Default |
|---|---|---|
| `STAGING_SMOKE_URL` | Overrides the smoke-check base URL if the staging Worker sits behind a custom domain. | `https://autocount-sync-api-staging.houzs-erp.workers.dev` |

### GitHub Environment

Create **Settings → Environments → Staging** (if not present). Recommended:
- No required reviewers (staging is meant to be fast). Promote-to-prod is the
  gate, not staging-deploy.
- Scope `STAGING_DATABASE_URL` to this environment so it can't leak into the
  prod workflow.

## Cutting a staging release

1. **Branch off `main`** for the work as usual:
   ```bash
   git checkout main && git pull
   git checkout -b feat/whatever
   # …code changes, including the migration in backend/src/db/migrations-pg/…
   ```
2. **Push to a feature branch + open a PR against `main`** — same as today.
3. **Send the same commit to staging** to deploy:
   ```bash
   git checkout -B staging
   git merge --ff-only feat/whatever     # or just hard-reset staging to the PR's tip
   git push origin staging --force-with-lease
   ```
   The push triggers `.github/workflows/deploy-staging.yml`:
   - Typecheck + tests
   - Apply pending migrations against `STAGING_DATABASE_URL`
   - `wrangler deploy --env staging`
   - Smoke check against the staging Worker URL
4. **Verify on staging.** Run the PR's acceptance checks against the staging
   stack. For UI work, point a local frontend at the staging Worker
   (`VITE_API_URL=https://autocount-sync-api-staging.houzs-erp.workers.dev npm
   run dev` in `frontend/`).
5. **Promote to prod.** Get explicit sign-off, then merge the PR to `main` —
   the existing `deploy.yml` runs prod migrations + deploys prod Worker.

### Renumbering a migration that already went to staging

Staging deploys before `main`, and migration numbers here are assigned at merge
time against current `main`. So the common sequence is: `0165_x.sql` [renumbered] is pushed
to `staging`, applied and tracked in the staging database, and then renumbered
to `0167_x.sql` [renumbered] because an unrelated PR took 0165 before this one merged.
Staging's `_pg_migrations` now holds a filename that will never exist again.

The runner handles this automatically **only when the rename is byte-identical**
— it matches the orphaned tracker row to the pending file by checksum and
repoints the row without re-running the SQL. So:

- Renumber with `git mv` and nothing else.
- Do not write the migration's own number inside the file. A header comment
  that says "migration 0165" has to change when the file becomes 0167, the
  checksum moves, and the automatic path is lost.

If the content did change, production stops with `DRIFT … probable_renumber`.
Staging does not: every staging workflow runs the runner with
`--tolerate-preview-leftovers`, so a tracker row whose file is gone (a preview
branch that was renumbered, closed or never merged) is a warning, and a file
edited after its preview ran is applied again. The tables and columns a preview
created stay on staging. Do not delete `_pg_migrations` rows by hand for this.

## Staging rollback

Staging is meant to fail fast and absorb the damage. If a staging deploy
breaks something:

- **Worker only**: `wrangler rollback --env staging` (one previous version).
- **Schema**: `pg-migrate.mjs` is forward-only (no `--revert` flag — by
  design, to keep the prod path one-directional). Prefer a new, reviewed
  forward-repair migration. If an incident requires a down script, keep it
  **outside** `backend/src/db/migrations-pg/` and run it directly against
  staging only after snapshot + approval:
  ```bash
  psql "$STAGING_DATABASE_URL" \
    -f backend/src/db/recovery-pg/<NNN>_<name>_down.sql
  ```
  Never delete or edit `_pg_migrations` ad hoc: checksum history is immutable,
  and removing a row makes the forward runner replay that file. Never place a
  `*_down.sql` file in `migrations-pg/`; the runner treats every top-level SQL
  file there as a forward migration. If no separately reviewed recovery script
  exists, the Supabase-snapshot path below is the only safe undo.
- **Worst case**: restore from a Supabase snapshot taken before the staging
  deploy. **Take a snapshot before any migration that's not trivially
  reversible** — Supabase Dashboard → Database → Backups.

## What stays on prod-only

- `deploy.yml` triggers, scope, and prod-only env vars are unchanged.
- The prod env block in `wrangler.toml` is untouched.
- Crons run on prod only (`[env.staging.triggers] crons = []`).
- Nothing in this workflow can target the prod Supabase or prod Worker name —
  `--env staging` flag forces the staging block, and `STAGING_DATABASE_URL`
  is a separate secret.

## Why two environments at all

Two reasons:
1. **Destructive schema work** (migrations adding non-nullable columns,
   renames, new tables with FKs) needs to be exercised against a real
   Postgres before prod. Local SQLite mirrors catch syntax, not the runtime
   shape.
2. **R2 / AE / Hyperdrive bindings** that the type system can't verify
   (env-shape only known at deploy time) need a runtime smoke against the
   actual bound resource.

For trivial, additive frontend-only PRs the staging detour is overkill —
merge straight to `main` per usual.
