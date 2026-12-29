# Store review copy: building its database

Run by the workflow `.github/workflows/review-copy.yml`
(`backend/scripts/review-copy/build.mjs`). The copy itself is described in
`docs/modules/store-review-copy.md`.

## What a build does

1. Takes a schema-only dump of production's `public` and `scm`. No rows are read
   from any business table; the names and checksums of applied migrations are.
2. Refuses the target unless it signs in as `review_app`, is neither production
   nor staging nor the database being dumped, keeps its extensions in schema
   `extensions`, and has the archived content shut to it.
3. Loads the structure, records the migrations, writes the marker
   `public.review_copy_marker`, grants `service_role`, seeds invented records,
   installs `backend/scripts/review-copy/guard.sql` [planned] when present and refreshes
   materialized views.
4. Reads the shape back on a fresh connection.

## Modes

| mode | copy is empty | copy already built |
| --- | --- | --- |
| `plan` (default) | whole build in one transaction, rolled back | read-only checks only |
| `apply` | builds | empties the two schemas, then builds |

`apply` needs the phrase `REBUILD THE REVIEW COPY`. The marker is written in the
last transaction, so a build that stops half way is refused by the Worker; run
it again.

## Settings

GitHub secrets `DATABASE_URL`, `REVIEW_DATABASE_URL`, `REVIEW_PASSWORD_HASH`
and `STORE_REVIEW_COPY_EMAIL`.

## The invented records

`backend/scripts/review-copy/seed.mjs`. Dates are relative to the build day in
Malaysia. Rebuild shortly before a submission: the Change Log shows the last
seven days and the reviewer's delivery run covers the build day and the thirteen
after it.

A new phone menu row needs a `MENU_CHECKS` entry and the rows its screen reads;
`backend/tests/reviewSeedMenu.test.mjs` fails until it has one. The check counts
rows in tables; it does not open the screen. IT Support and Meetings are not
served from this database.

## Running it locally

`backend/tests-pg/reviewCopyBuild.pg.test.ts` (with `TEST_DATABASE_URL`, and
`PG_DUMP` if `pg_dump` is not on the path) runs the build between two local
databases. Its source schema is rebuilt from the repository by
`backend/scripts/review-copy/local-schema.mjs`, which does not reproduce the
whole hosted schema.
