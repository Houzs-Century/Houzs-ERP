## Six views in `public` ran as their owner, so row level security did not reach them [high]

<!-- area: Database + security -->
<!-- status: fixed -->

**Note on detail.** This repository is public. This entry records the class, the fix and the
reversal; the measurements are in the private security report of 2026-12-25, with the owner.

**Symptom.** None visible, and the database linter reported it as six **ERROR**s of
`security_definer_view` on the production project for months with nothing reading the linter. Found
by the security audit of 2026-12-25, alongside `docs/bugs/0947-*`.

**Root cause (traced).** A view in Postgres runs as its OWNER unless it is explicitly created or
altered `security_invoker`. An owner bypasses row level security. So a view is a hole in RLS that
the tables underneath it cannot close: `20261225T0100` enabling RLS on those tables governs a direct
read and does **not** govern a read that arrives through one of these six views. Two of them also
cross into the `scm` schema, so the hole spanned schemas.

This is the trap in the pair of migrations, and it is why `20261225T0100` has three parts rather
than one: "enable RLS" is the obvious answer, it is what the linter's title suggests, and on its own
it would have closed part of this while reading as if it had closed all of it.

**Fix.** Migration `20261225T0200_views_security_invoker.sql`: `ALTER VIEW ... SET
(security_invoker = true)` on every view in `public` that is not already invoker-side, so the
caller's own access decides what the view returns.

**Why it is safe for the application.** A view that runs as the caller needs the CALLER to hold
SELECT on everything it reads. Established on production before the migration was written: the two
roles the application reaches the database as — `postgres` (Hyperdrive and the migration runner) and
`service_role` (PostgREST) — hold SELECT on **every** relation these views read, `scm` included, and
both carry `BYPASSRLS`, so the switch changes nothing about what the application sees. The
dependency walk found zero sources `service_role` cannot read. `anon` and `authenticator` hold
SELECT on none of them and neither bypasses RLS, which is the behaviour this migration exists to
make true through the views as well.

**Why this did not repeat migration 0189.** `0189` recreated a view with `DROP VIEW` + `CREATE
VIEW`; the recreated view came back with an empty ACL, the Sales Order list went down for every
user, and `0190` and `0191` were needed to repair it because nobody had written the grants down.
`ALTER VIEW ... SET (...)` changes an option on the **existing** object — it does not drop and
recreate, so the ACL is never emptied. That is the whole reason this shape was chosen over
recreating the views, and it was measured rather than assumed: owner, ACL and `service_role`'s read
were all compared before and after on staging and all three were unchanged.

**Verified against:** the staging project. All six views switched, all six still readable
afterwards, none reverted by the migration's own fallback, ACL unchanged on every one. Production is
applied by `deploy.yml` on merge.

**Reversible.** `ALTER VIEW ... RESET (security_invoker)` on the six, named in the migration's
`-- REVERSAL:` header because every view in `public` was owner-side going in. The migration also
records each view's prior setting into the table `20261225T0100` creates, when that table is
present, so a view added invoker-side later is not reset by mistake.

**One thing deliberately guarded against.** The record-keeping in part 0 is conditional on that
table existing. The two migrations are numbered in order and so apply in order when both are on
`main`, but an unconditional write against a missing table would fail the migration — and a failed
migration blocks every later one until somebody fixes it by hand.

**Ref.** Security audit 2026-12-25, with `docs/bugs/0947-*`.
