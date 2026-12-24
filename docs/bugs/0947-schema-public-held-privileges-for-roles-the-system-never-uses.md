## Schema `public` held privileges for two roles the system never uses, with row level security off [critical]

<!-- area: Database + security -->
<!-- status: fixed -->

**Note on detail.** This repository is public, so this entry records the class, the fix and the
reversal and **not** the measurements. The full audit — what was reachable, how it was proved, and
the request-log evidence — is in the private security report dated 2026-12-25 and was given to the
owner directly. Anyone fixing something adjacent should read that, not reconstruct it from here.

**Symptom.** None. No incident, no complaint, no slow page — and that is the point of filing it
`critical`. The database linter had been reporting it as an **ERROR** on the production project for
months, and nothing in this repo ever read the linter, so no check and no person ever saw it. It
was found by a security audit on 2026-12-25 that asked the running database a question instead of
reading a migration file.

**Root cause (traced).** The Worker reaches Postgres as `service_role` (PostgREST) and `postgres`
(Hyperdrive). Both bypass row level security, and every table in `public` is owned by `postgres`,
so the application has never needed RLS and nobody noticed it was off. Supabase's **default grants**
had meanwhile left the two roles its REST endpoint hands out — `anon` and `authenticated` — holding
privileges across `public`. Neither role is used anywhere in this system, so nothing ever failed and
nothing ever drew attention to it.

Two things made it worse than it looks, and both are why the fix has three parts:

- A `SECURITY DEFINER` view runs as its **owner**, which bypasses RLS. Enabling RLS on the tables
  under such a view does not govern reads through the view. There are six such views in `public`.
- `TRUNCATE` is **not** restricted by row level security at all. RLS alone leaves it granted.

So "enable RLS" — the obvious one-line answer, and the one the linter's title suggests — would have
closed part of this and read as if it had closed all of it.

**Fix.** Migration `20261225T0100_public_schema_deny_anon.sql`:

1. `ENABLE ROW LEVEL SECURITY` with **no policy** on every table in `public` that had it off. This is
   the posture `scm` and `connect` already hold in this same database, and the one HRMS migration
   `0056_onboarding_rls_audit_grant.sql` applied there on 2026-12-19 after the same linter finding.
2. `REVOKE ALL` from `anon` and `authenticated` across the schema — the part that governs the six
   views and removes `TRUNCATE`.
3. `ALTER DEFAULT PRIVILEGES ... REVOKE`, so the next table a migration creates does not arrive with
   the grants and the sweep does not decay into a one-off.

**Why it is safe for the application**, established before the migration was written: the two roles
the Worker uses both bypass RLS, no table in `public` carries `FORCE ROW LEVEL SECURITY`, the SPA has
no `@supabase/supabase-js` dependency and never calls `createClient`, `SUPABASE_ANON_KEY` is declared
in `backend/src/types.ts` and read nowhere in `backend/src`, and 24 hours of request logs contain not
one request as `anon` or `authenticated`.

**Reversible exactly.** Part 0 of the migration writes every object's prior state into
`public.security_lockdown_20261225` **before** anything changes, and the `REVERSAL:` header reads
from that table. It exists because of migration `0189`, which recreated a view, lost its ACL because
nobody had written the grants down, took the Sales Order list down for every user, and needed `0190`
and `0191` to repair.

**Verified against:** the staging project, which carried the same shape. After applying: every table
in `public` has row level security on, and `anon` can reach nothing. Privileged reads kept working
throughout. Production is applied by `deploy.yml` on merge.

**Still open, deliberately not in this PR.** The six views are also `SECURITY DEFINER`, which is its
own linter ERROR. Revoking the roles closes the exposure; making them `security_invoker` would be the
root fix and means recreating them — the exact operation that caused `0189` — so it needs its own PR
with the grants written down first. Likewise the linter's `function_search_path_mutable` warnings and
`pg_trgm` sitting in `public`.

**Lesson.** The database linter was reporting an ERROR on production for months and nothing ever read
it. One API call found in a minute what reading migration files had not found in months. This repo's
own rule is *the running system is the fact* — and it had no instrument pointed at this part of the
running system. A scheduled, read-only advisor check belongs beside the other `audit:` gates.

**Ref.** Security audit 2026-12-25.
