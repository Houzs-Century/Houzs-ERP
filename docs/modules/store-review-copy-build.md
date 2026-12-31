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
3. Loads the structure (without the row policies that name only another
   application's database login, which the copy does not have), records the migrations, writes the marker
   `public.review_copy_marker`, grants `service_role`, seeds invented records,
   installs `backend/scripts/review-copy/guard.sql` when present and refreshes
   materialized views.
4. Reads the shape back on a fresh connection.

## The rehearsal

The workflow runs `backend/scripts/review-copy/rehearse.mjs` in both modes,
before anything is dropped. It builds the copy on the job's own Postgres 17 from
production's structure, starts the app over it (`run-app.mjs`: PostgREST and
`wrangler dev`, entered through `local-entry.ts`, which adds the review Worker's
stand-ins to the app), signs in as a reviewer and runs `screens.mjs` once for each
demo company:

- every list call of every phone menu row with the screen's default filters (200
  and something to show);
- for a list that opens a record, every call that record's page makes (200);
- the defect photos;
- the New Sales Order, New Project, leave and service case forms. The order is a
  confirmed one, with the fair the form offers that day, sent after the same
  dry run the form makes.

In each company it then approves one AI change and rejects another, off the list
the phone's AI Approvals screen reads, and finds them again under Done and
Rejected. A failure stops the job. The
rehearsal does not load the Worker's outbound guard, which accepts only a hosted
database address.

## Modes

| mode | copy is empty | copy already built |
| --- | --- | --- |
| `plan` (default) | rehearsal, then the whole build in one transaction, rolled back | rehearsal, then read-only checks |
| `apply` | rehearsal, then builds | rehearsal, then empties the two schemas and builds |

`apply` ends by deploying the review Worker from the same commit. The website keeps
moving with `main` while the copy stays at its last build: run `apply` again before
a submission, and during a review when a change to `main` alters an API a screen reads.

`apply` needs the phrase `REBUILD THE REVIEW COPY`. The marker is written in the
last transaction, so a build that stops half way is refused by the Worker; run
it again.

## Settings

GitHub secrets `DATABASE_URL`, `REVIEW_DATABASE_URL`, `REVIEW_PASSWORD_HASH`
and `STORE_REVIEW_COPY_EMAIL`. `apply` also uses `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` to put the invented pictures in the copy's bucket
(`upload-pictures.mjs`) and to deploy the review Worker.

## The invented records

`backend/scripts/review-copy/seed.mjs`, for two demo companies (`COMPANIES`).
Each company's fairs carry an organiser and a brand, and the reviewer is on Sales
Attending for the running one, so the phone's order form fills its fair in the
first company. In the second the form opens on a place only (an app rule): tap
Fair and pick "Demo Outlet Hall - Demo Expo Organiser". The form takes that place
from the reviewer's running fair that started last in either company, so the
second company's running fair starts a day later than the first's.

Each company has three AI changes waiting (two product prices, one fair rental),
the shape the connector stores, with the Products and Projects switches on.
Their ids have the connector's form, which Approve all requires.
Approve saves the change in the copy; nothing is sent.
Each fair's chat holds one evening sales report by the reviewer. The phone lists a
change for 30 days after the build. The phone lists both
companies' changes together, each with its company's code. Dates are relative to the build day in
Malaysia. Rebuild shortly before a submission: the Change Log shows the last
seven days and the reviewer's delivery run covers the build day and the thirteen
after it.

It also loads the lists a required form field is picked from (addresses, product
options, categories, currencies, delivery fee settings, brands, event types,
organisers), and, when `backend/src/review/stand-ins/seed.ts` is present, that
file's rows.

A new phone menu row needs a `MENU_CHECKS` entry, its screen's calls in
`SCREENS` (`screens.mjs`) and the rows they read;
`backend/tests/reviewSeedMenu.test.mjs` fails until it has both. `MENU_CHECKS`
counts rows at the end of a build; the rehearsal is what opens the screens. IT
Support and Meetings are not served from this database: their `MENU_CHECKS`
entries are marked `standIn`, and the rehearsal reads them through the stand-ins.

## Running it locally

With `TEST_DATABASE_URL` (a local Postgres), from `backend/`:

- `tests-pg/reviewCopyBuild.pg.test.ts` runs the build between two local
  databases.
- `tests-pg/reviewCopyScreens.pg.test.ts` runs the rehearsal. It also needs
  `postgrest` on the path, `POSTGREST_BIN` or `POSTGREST_IMAGE`, and is skipped
  without one.

`PG_DUMP` names the `pg_dump` to use. The source schema of both is rebuilt from
the repository by `backend/scripts/review-copy/local-schema.mjs`, which does not
reproduce the whole hosted schema.
