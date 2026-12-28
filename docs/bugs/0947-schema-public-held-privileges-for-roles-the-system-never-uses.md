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

## The fix nearly broke a live integration, and the check that said it was safe asked the wrong question

Added while the pull request was open, before merge.

Another system reads a small number of tables out of this database as its own login role. That role
does not carry `BYPASSRLS`. Turning row level security on with no policy therefore turns its reads
into **zero rows** — not an error, zero rows, which is the worse shape, because the integration keeps
answering and starts answering wrongly.

**Why the verification missed it.** The staging run asked *"can privileged reads still work?"* and
answered yes. That answer was true, and it was about a different question: every role it exercised
**bypasses** row level security, so none of them could have been affected. The one role that could
be was never in the test. This is the trap this repository already has a name for — the check that
answers a different question, the one `UPDATE 1` and `res.count` both fell into — and it was walked
into again on the very migration whose header cites the earlier casualty.

**Staging cannot reproduce this class at all.** It has no non-bypassing login role; its Hyperdrive
role bypasses. So a green staging run is not evidence about production for anything role-shaped, and
saying "verified against staging" without that qualification overstates it.

**How it was actually settled.** A throwaway role of the same shape (login, `NOBYPASSRLS`, one
SELECT grant), created and dropped inside one statement on staging: the owner saw its rows, the role
saw **none** after the lockdown, and its rows again with one explicit SELECT policy. Both
directions, measured.

**Fix.** Part 4 of the migration: an explicit `FOR SELECT` policy for that role on exactly the
tables it already holds a `SELECT` grant for — driven off the grants, not a hard-coded list, and
skipped where the role does not exist, since a missing role would fail the migration and block every
later one. It widens nothing: the grant already exists, and the policy only stops RLS from nulling
it. Revoke the grant and the policy is inert. The grant stays the boundary.

**Worth keeping.** Enabling RLS with no policies is the right default and it is also a silent
denial. Before shipping it anywhere, enumerate every role holding a grant on the affected tables and
split them by `rolbypassrls` — the ones that do not bypass are the blast radius, and they are
invisible to any test run as a role that does.
