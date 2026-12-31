# Store review lock

Apple and Google need a sign-in that shows invented data only. Two Worker
settings turn this on. **While both are absent nothing changes for anybody who
does not hold the `Store Review` role**, and nobody does until the setup script
makes it.

| setting | names | absent |
| --- | --- | --- |
| `STORE_REVIEW_EMAIL` | the login held to the list below (trimmed, any letter case) | matches nobody |
| `STORE_REVIEW_COMPANY_CODE` | the demo company whose documents are never sent anywhere (`DEMO`) | matches nothing |

Neither value belongs in this repository or in `wrangler.toml`. Set both as
Worker **secrets**: `wrangler.toml` has no `keep_vars`, so a deploy removes a
plain variable typed into the dashboard.

## The account: deny by default

Held: the login the setting names, **and whoever has the `Store Review` role**.
The role keeps the account locked if its address or the setting is later changed,
removed or mistyped. Do not give the role to anybody else, and do not rename it.
**Disable the account before changing its address, its role or the setting.**

The list is `STORE_REVIEW_ALLOWED` in `backend/src/services/storeReviewGate.ts`:
sign in, me, sign out, forgot password and the invite or reset link, own
companies, the calls behind the phone's delivery run, job stop, proof of
delivery, trip location and Punch In / Out, the account removal request, and the
read-only demo records below. Everything else answers 403 with code
`store_review_scope`, so a route added later is shut without being listed.

It is checked in these places:

- `storeReviewGate`, registered in `index.ts` ahead of every mount, which holds
  the routes mounted before the sign-in middleware (`isPreAuthPath`: `/api/auth`
  account changes, `/api/mcp`, `/api/pos` and the rest). It reads the database
  for those only. A route mounted there must be added to `PRE_AUTH_PREFIXES`;
  the lock test fails until it is.
- `middleware/auth.ts`, for every other route, on the user it has verified
  (session pass, session and AI Connector token).
- `requireAuthed` in `routes/auth.ts` (own name, password, sign out everywhere),
  which holds the role even with the setting removed. With it removed the gate
  reads nothing, so `/api/mcp` and `/api/pos` sign-in are then held only where
  they pass through the two checks above.

If the gate cannot look the account up, it answers 503 to a change and lets a
read through.

### Read-only demo records

The Sales Order list, `DEMO-SO-1` and its payments, the Service Cases list and
one case, and the calendar events. All are `GET`.

- `storeReviewDemoOnly` (after `companyContext` in `index.ts`) refuses them
  unless the account's companies are exactly the company
  `STORE_REVIEW_COMPANY_CODE` names. Unset, or a company list that could not be
  read, refuses.
- `addStoreReviewReads` (`services/storeReviewRole.ts`) adds the two job rights
  those screens ask for to the signed-in user. The stored role stays empty.
- Order numbers are spelled out in the list, so `/mine`, `/customer-search` and
  the other reads beside them stay shut.

**Request account removal** answers this account as sent and stores and sends
nothing.

The phone menu shows this role only the pages that open (`mobile/reviewAccount.ts`),
filtered after the computer menu's pages and the overviews are added to it.

The user always comes from the session, never from a header or the body.
`backend/tests/storeReviewLock.test.ts` asks every registered route with the
review account's session and fails if one outside the list answers anything but
the refusal. It runs in the required check.

Accepting the invite gives this account **no company mailbox**
(`provisionPersonalMailbox`).

A screen that needs a new call for this account: add the line to the list, and
ask first what shared rows the answer carries. Drivers, helpers, lorries, GPS
and announcements are shared by all companies.

### What looks empty or refuses for this account

Notifications and announcements, IT Support, menu counters, the Profile tab's
staff, sales and service-case figures, the filters above the calendar, the project
behind a calendar event (the event does not open), an order's history tabs, the postcode area label on delivery stops,
and company branding. Password change, sign out everywhere, two-step setup,
and applying for or cancelling overtime, leave or a punch correction are
refused. Not walked through in a browser.

## The demo company: nothing is sent

| channel | where it is held |
| --- | --- |
| WhatsApp through Connect | `postConnectContact` (`services/connect.ts`) |
| Email other than a member invite or password reset | `sendEmail` (`services/email.ts`) |
| AutoCount write-back | `dispatchOne` (`scm/lib/autocount-outbox.ts`): the row is marked skipped |
| Venture Portal order feed | `drainVenturePortalOutbox` |
| Venture Portal catalogue, attendance, commission, retail | `companiesFor` |
| Delivery-problem notice to the Operation desks | `notifyDeliveryProblem` |
| Attendance to the HR system (HRIS) | `runHrisAttendancePush` (`routes/lib/hr-hris-push.ts`) |

If the setting is on and the company list cannot be read, the sender holds the
message back and records why.

Not held, because the review account cannot reach them: other in-app notices and
the lorry reminders pushed to phones (the demo data has no lorry). Anyone given
the DEMO company besides this account is outside what was checked.

## The review account's employee record

Punch In / Out answers only for an ACTIVE employee linked to the account in the
active company. The setup script inserts one in DEMO (`DEMO-EMP-1`, pay 0, no
statutory flags, no department) and never changes an employee already linked.
The HR screens filter on the active company (Trip Pay for Houzs also reads
2990, not DEMO), so it shows in DEMO only. The HRIS attendance push reads every company, so it
leaves the demo company out; while `STORE_REVIEW_COMPANY_CODE` is unset it
leaves nothing out.

HR's "add employees from ERP accounts" list is not filtered by company. Do not
pick Store Reviewer there for another company: the script then stops.

## Before each submission

**Run the setup script again shortly before each submission, and again whenever
a reviewer has completed the demo delivery.** Actions, **Run a backend script on
production** (`run-script.yml`), with the same four inputs as the first setup
below: `script` `setup-store-review-demo.mjs`, `env`
`STORE_REVIEW_COMPANY_CODE=DEMO`, `mode` `plan` first, then `apply` with
`confirm` `CREATE THE STORE REVIEW DEMO`.

It brings the demo stop back to "today, not yet delivered": `DEMO-SO-1`,
`DEMO-DO-1` and `DEMO-TRIP-1` are dated today (the phone's run sheet shows the
current month only), the delivery's arrival, signature, photos and location are
cleared, and a problem reported on it is removed. It adds no second copy and
touches the `DEMO` company only.

## Setting it up, in order

1. Deploy this code.
2. Set the two Worker settings.
3. **Finish Houzs Connect's set-up first** (its double-click,
   `scripts/store-review-setup.command` in `houzs-connect`), or at least have both
   `STORE_REVIEW_EMAIL` and `STORE_REVIEW_COMPANY_CODE` set on Connect's Worker.
   Do this before the plan and apply below, which create the `DEMO` company.
   Without them, Connect's next copy from the ERP creates `DEMO` there, adds every
   staff member who has all companies to it, and copies the review account in as
   an ordinary read-only member with no Connect lock: that login would open
   Connect unlocked once its password is set. Use the same address in both.
4. `backend/scripts/setup-store-review-demo.mjs`, `MODE=plan` first, then
   `MODE=apply`, run from Actions, **Run a backend script on production**
   (`run-script.yml`). First add the Actions secret `STORE_REVIEW_EMAIL`
   (Production environment) holding the same address as the Worker setting.
   **Never type the address into the `env` input**: the public log prints it.

   | input | plan | apply |
   | --- | --- | --- |
   | `script` | `setup-store-review-demo.mjs` | the same |
   | `mode` | `plan` | `apply` |
   | `confirm` | empty | `CREATE THE STORE REVIEW DEMO` |
   | `env` | `STORE_REVIEW_COMPANY_CODE=DEMO` | the same |

   The script stops if the code differs. It cannot read the Worker, so check
   that both Worker settings say the same as what it was given. Its tests run it
   on a throwaway local database holding only the tables it touches
   (`tests-pg/storeReviewDemoSetup.pg.test.ts`).
5. Press **Forgot password** for that address and set the password from the
   mail. The login is still `invited`, so the mail is an **invitation** ("You're
   invited to ...", good for 14 days), not a password reset. It is sent only if
   all of these hold: the address is a mailbox somebody can read; the Worker has
   `RESEND_API_KEY`; Settings, Email has the master switch, **Password reset
   emails** and **Team member invitations** on; and the email limit was not hit
   in the last hour. The demo company setting does not hold it. With the
   invitations switch off the page still says it was sent: the Email log then
   shows `channel disabled`. No Email log row at all means the link was not made
   (Worker log: `forgot-password send failed`). Then sign in as it in a desktop browser, open the
   developer tools' Network tab and look at any call outside the list (for
   example notifications): it must be **403** with code `store_review_scope`. A
   200 means the lock is not on: disable the account.
6. The same script with `env` set to
   `STORE_REVIEW_COMPANY_CODE=DEMO;STEP=retire-driver` (`plan`, then `apply`
   with the same `confirm`), so the Fleet driver row the login
   was given leaves the real pickers. Until then that row is visible to staff.
7. Sign in on a phone and walk the delivery and punch screens.

Do not invite this account from the Team screen: it puts a new member in Houzs
Century unless another company is picked. Keep the position Outsource
Transporter: it keeps the account out of the default staff list.

## The review copy's Worker (`backend/src/review/`, `[env.review]`)

The same ERP served as a second Worker on invented data. Only the workflow `review-copy.yml` deploys it, right after rebuilding its database, so its code and tables are the same build.

- It answers 503 unless every setting it needs is there, the database login is `review_app` (no special rights, member of no other role), no API role can enter an `archive_*` schema, `public.review_copy_marker` (`id`, `archive_schema`) holds exactly one row that the REST API of the project named by `REVIEW_PROJECT_REF` returns too, the archive schema it names exists, and the account named by `STORE_REVIEW_COPY_EMAIL` exists and is held still by the database (below). Rechecked every minute.
- The app gets only the names in `KEPT` (`review/env.ts`). A new binding or setting the copy needs is added there.
- Outside calls: the review project's `/rest/v1/` (schemas `scm`, `public`) and static files on our own host. Everything else throws, and the edge cache is off.
- Session tokens leave with `rv1.` (on `/api/auth/*`, `/api/threepl/auth/*` and view-as) and lose it on the way in; unmarked tokens and all cookies are dropped, except that the link pages (`/api/portal/*`, `/api/supplier-portal/*`) keep their link's own token, and a refused one leaves the cookie alone. `hz_review` only routes; it grants nothing.
- Closed: `CLOSED` in `review/refusals.ts` (connectors, point of sale, two-step set-up, machine routes, public booking pages other than the copy's own: see `store-review-stand-ins.md`). Refused: password changes, and edits to the review account, its role, position and department.
- The copy's database refuses the same changes from anywhere in the app: `backend/scripts/review-copy/guard.sql`. The build installs it after seeding; a build or repair that means to change the account says `SET LOCAL review.build = 'on'` first.
- The database's earlier content is moved aside once (`backend/scripts/review-copy/archive.sql`, undone by `reverse.sql`). It changes nothing and names the object if any view, rule, routine, foreign table or parent table outside the moved schemas reaches the moved content. Extensions live in the schema `extensions`, which the copy may use and does not own, so the build names them there (`extensions.gin_trgm_ops`, `extensions.citext`) and never creates one in `public` or `scm`.
- The build creates `public.review_copy_marker` and grants `service_role` SELECT on it.
