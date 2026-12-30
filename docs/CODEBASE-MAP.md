# Houzs ERP — Codebase Map

Orientation for anyone (human or agent) opening this repo cold: what each area is
FOR, how the areas relate, and which parts will mislead you if you trust your
instincts. Read this before your first grep.

**This file carries judgement only.** Every count, inventory and file size lives in
[`docs/generated/codebase-map-facts.md`](./generated/codebase-map-facts.md), which is
computed from the tree by `backend/scripts/gen-codebase-map.mjs`. Go there for:
route modules and their endpoint counts, the two migration trees and their highest
numbers, the largest source files, the desktop route table, the mobile screen list,
and the derived desktop/mobile destination pairing.

> The previous version of this file was hand-written end to end, including the
> numbers. It rotted invisibly: by 2026-07-21 it claimed 82 backend route modules
> against a real 122, described route modules that had been deleted months earlier,
> and returned zero hits for "Sales Report", "scan-so", "Announcement" and
> "fulfillment". That is why the split exists. **Do not copy generated numbers back
> into this file** — a number typed here is a number that will be wrong.

Regenerate: `node backend/scripts/gen-codebase-map.mjs`.
Check for drift: `npm --prefix backend run audit:map`.

**Gated in PR CI, never in `deploy.yml`** — since 2026-08-12, and the split is
the whole point. Both failure modes are real and they pull in opposite
directions:

- *Gated on the deploy* is how `audit:routes` jammed production twice in one day.
  A stale doc must never stop a release.
- *Gated nowhere* is how this very file's data rotted: from 2026-07-22 to
  2026-08-12 the generator crashed on every invocation (`#925` renamed the vitest
  config it read by hardcoded name), so `audit:map` crashed with it and the facts
  file stood frozen at its first and only generation — 116 production migrations
  behind by the end. Over the same period `route-capability-matrix.csv`, which
  IS gated, stayed byte-perfect.

A PR check is the shape that survives both: it stops the drift at the point
someone can fix it, and it cannot wedge a deploy. The staging-bench entry in
`docs/LESSONS.md` carries the class.

---

## 1. What ships

Two independently deployed apps in one repo, plus two small side services.

| Path | What it is | Deploy |
|---|---|---|
| `backend/` | Cloudflare Worker (`autocount-sync-api`), Hono. The ONLY writer of business data. | `.github/workflows/deploy.yml` on push to `main` |
| `frontend/` | React + Vite SPA on Cloudflare Pages, served at `erp.houzscentury.com`. | same workflow, separate job |
| `pos/` | Houzs POS, the cash & carry booth app: its own Vite + React PWA on Cloudflare Pages (`houzs-pos`, `pos.houzscentury.com`), same Worker backend. Guide: `docs/modules/pos.md`. | `.github/workflows/deploy-pos.yml` on push to `main` |
| `shared/` | Code BOTH apps bundle, imported by neither app's `src` from the other's (`scripts/check-layout.mjs`). Today: the Sales Order, Purchase Order, Sales Invoice and GRN PDF layouts and what they read (`shared/src/`, mirroring the `frontend/src/` paths it came from; the frontend keeps one-line re-exports at the old paths). The Worker reaches it only through `backend/src/lib/shared-pdf.ts` (AI Connector `get_pdf`). Kept DOM-free by the backend typecheck; `backend/tests/pdfSharedBoundary.test.ts` holds the graph and the workflows to it. Not covered by either app's Oxlint config yet. | both jobs (`ci.yml` changes and `deploy.yml` filters list `shared/**` for both halves) |
| `e2e/` | Playwright specs run against STAGING, not prod. | `staging-e2e.yml` |
| `mail-sync/` | Standalone IMAP poller that POSTs received mail into the Mail Center ingest. | `mail-sync.yml` |
| `reference/` | Non-code: the legacy Google Apps Script exports and brand assets. Never imported. | — |

`deploy.yml` splits by changed path, so a frontend-only push does not redeploy the
Worker. The backend job runs `audit:routes`, `audit:job-types`,
`audit:work-order-states`, `typecheck`, then `pg-migrate.mjs` against production,
then deploys, then smoke-checks. **Migrations run before the Worker goes live and
on every deploy** — which is why a single broken migration file blocks all
deploys, not just its own.

The screens publish only after the server release succeeded, or had nothing to
release (`screens-gate`, `scripts/lib/release-gate.mjs`); see
`docs/STAGING-RELEASES.md`.

`npm test` is NOT in that list any more — it moved out to the separate
`backend-tests` matrix job, and `deploy.yml` says so in its own comment beside
the gap. This sentence still named `test` between `typecheck` and `pg-migrate`
until 2026-08-14; the assertion at the top of the backend job is what keeps the
suite a gate now, not its presence in this sequence.

## 2. Backend — what each area is for

- `src/index.ts` — the whole mount order in one file. Public/pre-auth routers are
  mounted BEFORE `app.use("/api/*", auth)`; everything after it requires a bearer
  session, then `companyContext`, then opt-in `idempotency`. If you add a route that
  must work without a session, mount order is the control, not the handler.
  It also owns the cron `scheduled()` handler and the Queue `queue()` consumer.
- `src/review/` — the store-review copy's Worker entry (`[env.review]`, deployed only by `review-copy.yml`):
  settings allow-list, outbound fetch guard, database proof. See
  `docs/modules/store-review-lock.md`.
- `src/routes/` — the NATIVE Houzs modules: auth/users/roles/positions/departments,
  projects (the events ERP), ASSR (after-sales service) plus its customer/supplier
  portals, mail center, announcements, agent console, assistant, search, audit.
- `src/scm/` — the furniture supply chain, **vendored from the 2990 codebase**
  (see §4). Mounted at `/api/scm/*` behind `requireScmAccess`, with its own
  `routes/`, `lib/`, `middleware/` and `shared/`. It talks to the Postgres `scm`
  schema through supabase-js, not through the d1-compat shim the native routes use.
  Two subsystems living in one Worker with two different data-access styles is the
  single most confusing thing about this codebase; check which half you are in
  before copying a pattern.
- `src/services/` — cross-cutting logic the routes call: permissions, page access,
  position policy, capabilities, org scope, email, AutoCount, agent scheduling.
  `capabilities.ts` is the one to know: it resolves server-side booleans that both
  the desktop and the mobile shell consume, so a gate is decided once.
- `src/middleware/` — `auth`, `companyContext`, `idempotency`, `rateLimit`,
  `requestLog`, the two portal-token guards, and `db` (the D1-shaped shim over
  Postgres, see §4).
- `src/db/` — `schema.pg.ts` (Drizzle), `pg.ts` (the connection settings that were
  bought with an outage — do not "tidy" them), and the two migration trees.
- `src/scm/lib/` — the pure, testable half of the SCM rules: pricing, FIFO costing,
  document numbering, sales scope, fair-report access, amendment/revision logic. If
  a rule could be wrong about money or about who may read something, it belongs here
  with a test beside it, not inline in a route.

## 3. Frontend — what each area is for

- `src/main.tsx` — forks by URL prefix BEFORE React mounts: `/survey`, `/track`,
  `/portal`, `/reset` and `/invite` bypass the staff `AuthGate` entirely, so public
  pages never download the dashboard bundle. Also the canonical-domain redirect and
  the view-as token hand-off.
- `src/auth/AuthGate.tsx` — where the two surfaces split: `useShellIsMobile()` decides
  whether the desktop `<App/>` route tree mounts or the mobile shell does. It follows the
  width; on a touch device it waits while something is in progress (`mobile/workInProgress.ts`;
  a screen holding a picked file or signature declares it with `useUnsavedWork`). Read §7.
- `src/App.tsx` — the entire desktop route table plus the guard components
  (`Guard`, `PageGuard`, `ScmGuard`, and the purpose-built ones). Every page is
  `React.lazy`. Guards are documented in place; the docblocks explain WHY a cohort
  is admitted and are more authoritative than any summary here.
- `src/pages/` — native Houzs pages (Projects, ServiceCases, Team, Sales, Settings,
  Announcements, Mail Center, hubs).
- `src/pages/scm-v2/` — the VENDORED 2990 SCM pages. This is the canonical `/scm/*`
  surface; the older native `pages/scm/*` set was retired at the cutover.
- `src/vendor/` — wholesale copies of 2990's `scm`, `shared` and `design-system`
  packages, reached through the `@2990s/*` aliases declared in
  `frontend/vite.config.ts`. Data hooks for the whole SCM surface live in
  `vendor/scm/lib/*-queries.ts`.
- `src/mobile/` — the phone app (§7). A first-class surface, not a responsive tweak.
- `src/portal/` — the tokenised customer-facing case portal.
- `src/api/client.ts` — hand-rolled fetch client: bearer token, GET-only retry with
  backoff (this is what survives Hyperdrive cold starts), short in-memory SWR cache,
  cross-tab invalidation. Mutations are never retried.

## 4. Traps

**Two migration trees; only one reaches production.** `migrations-pg/` is applied to
prod by `deploy.yml` on every deploy. `migrations/` is the D1/SQLite tree — it is
NOT dead and must not be deleted, but nothing applies it to production: it exists so
backend vitest can build an in-process D1 with the same shape
(`vitest.config.mts` reads it with `readD1Migrations`). Prod has no D1 binding at all. A schema change
that must hold in prod goes in `migrations-pg/`; a mirror in `migrations/` only
buys test parity. The generated facts file states which is which, derived from the
workflow and the runner scripts rather than from anyone's memory.

**Migration numbers are labels, not identities.** `pg-migrate.mjs` keys
`_pg_migrations.filename`, so historical duplicate numbers are harmless and several
exist. `backend/tests/migrationNumbers.test.ts` freezes those and fails on any NEW
duplicate — including against a `.TEMPLATE` file, which owns its number from the day
it lands. Pick the number at merge time, not at branch time.

**A migration and a run repair script are the two things a revert cannot undo,
and both are gated.** `npm --prefix backend run audit:release-discipline` (a step
of the required `backend-typecheck` check) fails a migration at or above the
recorded floor with no `-- REVERSAL:` note, and a `backend/scripts` script that
opens a database and writes without a plan-default MODE gate, a CONFIRM phrase, a
fresh-connection re-read that asserts the SHAPE, and a `RE-RUN:` header line. The
existing tree is grandfathered rule-by-rule in
`backend/scripts/release-discipline-grandfathered.json`; that list may only
shrink, and the gate prints its size on every run. Rules and rationale live in
`CLAUDE.md`; the counts live in the gate's own output, never here.

**`frontend/src/vendor/scm`, `frontend/src/vendor/shared`,
`frontend/src/pages/scm-v2` and `backend/src/scm` are VENDORED.** They were copied
from 2990 to stay diffable against their source. Do not casually rename, reformat or
"modernise" them, and do not fold their helpers into the native tree: the value is
that a 2990 file and its Houzs copy still look alike. Fix bugs in place, narrowly.

**The d1-compat shim.** `middleware/db.ts` swaps `env.DB` for a D1-shaped wrapper
over Postgres so legacy `env.DB.prepare(...)` call sites keep working — it rewrites
`?` placeholders, `datetime('now')`, and synthesises `meta.changes`. It is why
`sqlite`-looking code runs on Postgres. It also means a `timestamptz` column
compared against a shim-rewritten `datetime('now')` becomes `timestamptz < text` and
throws; write those predicates PG-native.

**`/api/scm/*` swaps the identity.** Inside the SCM subtree `c.get('user')` carries
an `scm.staff` UUID, while the native tree carries the Houzs bigint user id. Routers
that need the Houzs user (agent console, inbox busting) are deliberately mounted
OUTSIDE `/api/scm` for exactly this reason.

**Retired but still on disk.** `frontend/src/pages/scm-v2/Drivers.tsx` has no
importer and `/scm/drivers` is deliberately not mounted (the Drivers section lives
inside `/scm/fleet`). A file existing is not evidence a feature is live; check
`App.tsx` for the route. The house rule is "off, not hidden": a gated feature has no
nav entry, no mounted route and no query firing.

**Docs that are historical.** Plans, ledgers, handoffs, audits and the archived
cutover records (the abandoned Supabase project, the bound D1) were removed from
`docs/` on 2026-09-15 and are kept under the git tag `archive/docs-2026-09-15`.
They describe the past, not today. See `docs/README.md` for what remains.

## 5. Files that are too big to read whole

These files exceed what is worth loading into a context window, and reading them
whole is the most common way a session runs out of room before it starts working.
**Locate by grep, then read by line range.** The exact sizes are in the generated
facts file; the point here is the shape of each file so you can jump.

> Sizes were typed inline here until 2026-08-13 and had rotted exactly as this
> file's header warns: `Projects.tsx` was labelled "~12,400 lines" against a real
> 14,867, and `mfg-sales-orders.ts` "~10,400" against 12,094. They are gone rather
> than refreshed — a number typed here is a number that will be wrong again.

**These files may no longer grow.** `scripts/file-size-ceilings.json` records what
each one already is, and `npm run check:file-size` fails CI if any exceeds its
recorded ceiling — see [`docs/repo-hygiene.md`](./repo-hygiene.md). Nothing forces
them to be SPLIT; the ratchet only stops the problem getting worse, and a ceiling
may only fall. If you are adding to one of these, put the new code in its own
module: that is now the path of least resistance, by design.

- **`frontend/src/pages/Projects.tsx`** — the entire events ERP in
  one module, four view components plus a detail page. In order: pickers and small
  helpers, `Projects()` (the shell), `ProjectsListView`, `ProjectsFinancesView`,
  `ProjectsAnalyticsView`, `ProjectsCalendarView` (with its popovers and day modal),
  `CreateProjectPanel`, then `ProjectDetail` and everything under it — team, spec
  strip, stage stepper, tasklist sections, documents, checklist rows, stock
  transfers, and the logistics crew/schedule editors at the very bottom. Grep the
  component name, then read around it.
- **`backend/src/scm/routes/mfg-sales-orders.ts`** — the Sales Order
  module, and the pricing-critical one. Top third: the guards and gate helpers
  (`soHasDownstream`, `soProcessingLocked`, `soStatusTransitionError`,
  `gateSoFinance`) and the validation helpers. Middle: `createSalesOrderCore` and the
  exported `createDraftSalesOrder` — the factored create path that scan-to-SO also
  calls, so never reimplement a create beside it. Then header PATCH and delivery-fee
  re-derivation, then item CRUD with `recomputeTotals`, then per-line photos, then
  payments (`recordSoPaymentRow`), then the debtor lookup at the end.
- **`frontend/src/pages/ServiceCases.tsx`** — ASSR. `ServiceCases()`
  and the list/board/calendar views first, then `CreatePanel`, then `DetailContent`
  and the exported `ServiceCaseDetail`, then the detail's parts: stage rows,
  inspection and verification cards, logistics, print and portal-link menus, cost
  tracking, customer history, and the per-item editors last.
- **`frontend/src/pages/scm-v2/Products.tsx`** — tabbed: `SkuMasterTab`
  (with its virtualised row list; the Edit Prices row, its inline editors and the
  stage/save helpers live in `frontend/src/pages/scm-v2/products/SkuEditRow.tsx`) occupies the first half,
  `MaintenanceTab` and its left-rail sub-tabs the second, CSV import/export helpers
  at the end. The `/scm/maintenance` route renders this same file.
- **`frontend/src/pages/Team.tsx`** — user management. `Team()` shell,
  `MembersTab`, `MemberDetail` / `MemberCard` / `EditMemberPanel`, brands panel, then
  `OrgChartTab` and its drag-and-drop machinery at the bottom.
- **`backend/src/scm/routes/scan-so.ts`** — see §6. Anthropic plumbing
  and catalog loading first, then prompt construction and cache warming, then slip
  normalisation and validation, then the sample/rule distillation layer, then the
  route handlers.

Anything else near the top of the generated list (`delivery-orders-mfg.ts`,
`SupplierDetail.tsx`, `backend/src/routes/projects.ts`, `MobileNewSO.tsx`,
`MobilePMS.tsx`) deserves the same treatment. `backend/src/routes/projects.ts` is
the friendliest of them: it carries `// ──` section banners you can grep for.

## 6. Subsystems that are easy to miss

**Sales Report (the code says "Fair Report").** Route `/reports/fair-report`, page
`frontend/src/pages/scm-v2/FairReport.tsx`, sidebar label "Sales Report". Exhibition
performance across four document stages (SO / DO / Invoice / P&L). The access matrix
is owner-ruled and per-stage: `backend/src/scm/lib/fair-report.ts` holds it as pure
functions with tests, and `frontend/src/auth/salesAccess.ts` mirrors the same cohort
so the nav entry, the route guard and the API agree. If you search for "Sales
Report" in the source you will find almost nothing — search `fairReport`.

**Scan-to-SO (handwritten slip OCR).** `backend/src/scm/routes/scan-so.ts` turns
phone photos of carbon-copy showroom order slips into a draft Sales Order via Claude
vision. Two paths: `/scan-so/extract` (synchronous, feeds the desktop
`vendor/scm/components/ScanOrderModal.tsx`) and `/scan-so/enqueue` (a Cloudflare
Queue job — `SCAN_QUEUE`, consumed by `queue()` in `backend/src/index.ts` — which
creates a DRAFT SO through `createDraftSalesOrder` and notifies the operator). It
learns: operator-confirmed corrections are distilled into per-salesperson rules plus
a shared `__GLOBAL__` alias dictionary, refreshed on confirm and again by a
Sunday-gated weekly cron. A sibling, `scan-payment.ts`, OCRs card-terminal receipts
and doubles as the payment slip upload. `MobileScan.tsx` is the phone front end.

**Announcements.** Office notices with acknowledgement receipts.
`backend/src/routes/announcements.ts` (reading is open to every signed-in user and
audience-filtered server-side; `announcements.write` gates every write), desktop
`pages/Announcements.tsx` plus the `components/AnnouncementBanner.tsx` pop-up over
the shared `useAnnouncementBanner.ts` hook, and on mobile `MobileAnnouncements.tsx`
+ `MobileAnnouncementPopup.tsx` + `MobileAnnouncementMedia.tsx` with
`useAnnouncementUnread.ts` for the badge. Both pop-ups render the same hook — that
symmetry was bought by a bug and should not be undone.

**Mail Center.** An in-ERP shared inbox: `routes/mail-inbound.ts` is the pre-auth,
secret-guarded ingest fed by the standalone `mail-sync/` poller;
`routes/mail-center.ts` is the authed read/reply/compose surface; the pages are
`pages/MailCenter/*` and `mobile/MobileMailCenter.tsx`.

**AI Connector (MCP).** Staff connect Claude / ChatGPT with their own login at `/api/mcp`
(`routes/mcp.ts`, admin `routes/mcpAdmin.ts`, logic `services/mcp-*.ts`). Every read is an
in-process GET as the person; the only writes are confirm-first actions through
`services/mcp-inner.ts ACTION_ALLOWLIST` (meeting, email, Mail Center reply, service-case
note), each behind an admin switch. Tool list, prompts and output schemas per role:
`services/mcp-round4c.ts`; actions: `services/mcp-write-actions.ts`. Morning brief / urgent alert
emails (cron `*/15` and `3,33`, built as the person): `services/mcp-proactive*.ts`, unsubscribe
`routes/mcpBrief.ts`. Help tools (how_to, module_overview, glossary, explain_error, onboarding): `services/mcp-howto*.ts`; screen map + explain_screen / where_is: `services/mcp-screen*.ts`; `?highlight=` helper `components/HighlightFromUrl.tsx`, index `docs/modules/how-to-guides.md`. Page `pages/AiConnector.tsx` (+ `AiConnectorBrief.tsx`).
Rules: `docs/modules/ai-connector.md`.

**Meetings.** Meeting rooms shared by every company and ERP. Rooms, meetings and guest
links live in the Houzs IT Hub; `routes/meetings.ts` relays to it (staff at `/api/meetings`,
guests at `/api/public/meetings`), `services/meetingsDirectory.ts` sends the staff list hourly.
Pages: `pages/Meetings/*`, the guest page `pages/Meetings/MeetingBook.tsx` (`/book/:code`), phone
`mobile/MobileMeetings.tsx`. Rules: `docs/modules/meetings.md`.

**The 2990 mirrors.** `/api/sync/{so,amendment,customer,staff,warehouse}-mirror` are
pre-auth, secret-guarded receivers called by the 2990 database itself. They are
mounted at the top level, outside `/api/scm`, and are separate routes on purpose so
one mirror stalling cannot wedge the others.

**Fleet Maintenance & Compliance (Phase 1).** Route `/api/fleet-maintenance`
(`backend/src/scm/routes/fleet-maintenance.ts`), page
`frontend/src/pages/FleetHealth.tsx` at `/fleet-health`, gated by the flat
`fleet.read` / `fleet.write` permissions (via `requireHouzsPerm`). It BUILDS ON
the existing SCM fleet master — `scm.lorries` IS the vehicle master; it reuses
`scm.lorry_maintenance` (out-of-service windows), `scm.lorry_service_records`
(mileage / next service / repair cost), `scm.drivers` (`drivers.vehicle` = plate)
and `scm.warehouses` (region). The ONE new table is `scm.lorry_compliance_documents`
(mig 0202): the compliance vault with append-only renewal history + the doc types
the flat columns can't hold (APAD, cross-border, PUSPAKOM result). It syncs the
existing flat `road_tax_expiry`/`insurance_expiry`/`puspakom_expiry` columns on
`scm.lorries` as the denormalized "current" value so the old Fleet strip keeps
working. Mounted OUTSIDE `/api/scm` (top-level) with `supabaseAuth`, so the gate is
`fleet.read/write` alone, not `scm.access`. Vehicle status is DERIVED, never stored
— the state machine + expiry-reminder ladder are pure functions in
`backend/src/services/fleet-status.ts` (tests: `backend/tests/fleetStatus.test.ts`),
run server-side so the frontend never re-derives them. `mig 0055` already dropped a
duplicate `public.lorries` once; this module does NOT repeat that.

## 7. Desktop and mobile are two surfaces over one logic layer

The phone does not render the desktop tree. `useShellIsMobile()` in
`auth/AuthGate.tsx` mounts `mobile/MobileApp.tsx` INSTEAD of `<App/>`, and
`MobileApp` is a `useState` screen machine, not a router — `mobile/mobileRoute.ts`
is what maps a URL onto a mobile destination, and its header explains what happens
when that mapping is missing (every URL used to render the Sales Orders list under
someone else's title). Consequences you must respect:

- A new desktop route is invisible on phones until `mobileRoute.ts` /
  `MobileApp.tsx` know about it. It will not 404 — it will land somewhere.
- Every mobile menu row must declare its gate (a matching desktop nav entry,
  `gateVia`, a backend `capability`, or an explicit `alwaysShow` justified in
  `mobileMenuGates.test.ts`). CI fails a row that declares none.

**The standing owner rule: ONE shared logic layer. Desktop and mobile must not fork
behaviour.** Permission decisions belong in the backend capability
(`services/capabilities.ts` → `/auth/me`), consumed identically by both surfaces —
not re-derived in the frontend, which is how the two ended up admitting different
cohorts before. Anything one surface can do that the other cannot is a divergence to
be reported, not a feature to be preserved: mobile POD once carried a
money-collection panel the desktop DO detail had no equivalent for, and the ruling
was to delete it.

The full derived pairing — every mobile destination, the desktop page module for the
same path, and the mobile screen that answers it — is table 6 of the generated facts
file. The pairs that are hand-written on BOTH sides, and therefore must be changed
together, are:

| Feature | Desktop | Mobile |
|---|---|---|
| New Sales Order | `pages/scm-v2/SalesOrderNew.tsx` | `mobile/MobileNewSO.tsx` |
| SO list / detail | `pages/scm-v2/MfgSalesOrdersListV2.tsx`, `SalesOrderDetailV2.tsx` | `mobile/MobileSalesOrders.tsx`, `MobileSODetail.tsx` |
| SO list second-level filters (shared state `vendor/scm/lib/so-list-filter-state.ts`) | `pages/scm-v2/SoListFilterBar.tsx` | `mobile/MobileSoFilterSheet.tsx` |
| SO amendments | `pages/scm-v2/Amendments.tsx` | `mobile/MobileAmendments.tsx` |
| Service cases (ASSR) | `pages/ServiceCases.tsx` | `mobile/MobileServiceCase.tsx` |
| Projects / PMS | `pages/Projects.tsx` | `mobile/MobilePMS.tsx` (+ `MobileGantt.tsx`) |
| Announcements | `pages/Announcements.tsx`, `components/AnnouncementBanner.tsx` | `mobile/MobileAnnouncements.tsx`, `MobileAnnouncementPopup.tsx` |
| Sales Report | `pages/scm-v2/FairReport.tsx` | `mobile/MobileFairReport.tsx` |
| Delivery planning | `pages/scm-v2/DeliveryPlanning.tsx` | `mobile/MobileDeliveryPlanning.tsx` |
| Stock card | `pages/scm-v2/StockCard.tsx` | `mobile/MobileStockCard.tsx` |
| Stock transfer (new) | `pages/scm-v2/StockTransferNew.tsx` | `mobile/MobileStockTransferNew.tsx` |
| Mail Center | `pages/MailCenter/Inbox.tsx` | `mobile/MobileMailCenter.tsx` |
| Meetings | `pages/Meetings/index.tsx` | `mobile/MobileMeetings.tsx` (same page) |
| Notifications / inbox | `pages/Notifications.tsx` | `mobile/MobileInbox.tsx` |
| Global search | `components/GlobalSearch.tsx` | `mobile/MobileSearch.tsx` |
| Calendar | Projects calendar view (in `pages/Projects.tsx`) | `mobile/MobileCalendar.tsx` |
| Convert-to-DO/SI/GRN/PO | the `*From*` pages under `pages/scm-v2/` | `mobile/MobileConvertWizard.tsx` |

Everything else on the phone is served by ONE generic engine —
`MobileModuleList` / `MobileModuleDetail` / `MobileModuleForm`, driven by a
`MODULE_CONFIGS` entry. Adding a list-shaped SCM module to mobile is a config entry,
not a new screen; check that before writing one.

Mobile-only, with no desktop twin: `MobilePOD.tsx` (driver proof-of-delivery) and
`MobileScan.tsx` (slip capture). Both are field tools; the desktop equivalents are
the DO detail page and the scan modal respectively, which is close but not the same
screen.

## 8. Switches and states worth knowing before you debug

Each verified against the tree; if you are reading this long after 2026-07-21,
re-check the cited file rather than trusting the line.

- **SCM writes are FROZEN for Houzs right now.** `scm.app_config` key
  `scm.write_freeze` holds `'1'`, and `scm/lib/write-freeze.ts` (mounted ahead of
  every SCM sub-router) refuses every non-GET on `/api/scm/*` for company 1.
  Company 2 (2990) is unaffected — the value is a company id list, not a boolean.
  If an SCM write "mysteriously" 503s with `error: write_frozen`, this is why,
  and it is deliberate. The value also takes a per-module exception clause
  (`'1 - scm.sales.orders'`) for the staged go-live lift. Read the current state
  with the **SCM write freeze — status (read-only)** workflow or
  `GET /api/scm/write-freeze`; grammar, the staged sequence and the one-command
  rollback were in the write-freeze runbook, now only in the tag
  `archive/docs-2026-09-15`. Do not change the value to test something — it gates a
  live business.
- **AutoCount has TWO channels and this bullet used to describe only one.** The
  LEGACY relay's writes are hard-off in code — `AUTOCOUNT_WRITES_DISABLED = true`
  in `backend/src/services/autocount.ts`, a code edit to flip — while its inbound
  pulls are env-gated (`AUTOCOUNT_SYNC_DISABLED` in `wrangler.toml`) and are ON.
  That constant does **not** gate the ERP -> AutoCount WRITE-BACK, which is a
  different service (`AcSyncService` on the AutoCount host) reached through
  `AC_SYNC_URL` — set since PR #2030 — and gated instead by the DB toggle
  `scm.app_config` -> `scm.autocount_writeback`, still `'off'`. Reading the
  constant alone and concluding "nothing can reach AutoCount" is the mistake this
  wording invited; `docs/autocount-integration-map.md` is the map.
- **Cost/margin display** is env-gated by `COSTING_DISPLAY_ENABLED`, parsed by
  `scm/lib/costing-enabled.ts`. Set false and every sales document strips cost from
  the wire, not just from the UI.
- **Session-revocation fallback is OFF** (`SESSION_FALLBACK_ENABLED = "false"` in
  `backend/wrangler.toml`, parsed by `services/sessionCache.ts`). While off, an
  authenticated request whose authoritative session read FAILS is rejected — a DB
  blip logs everyone out until it clears, and revocation is never delayed. Set it
  to `"true"` and, during a DB read failure only, `getUserBySession` may re-serve a
  session the DB most recently confirmed active for up to `SESSION_FALLBACK_TTL_MS`
  (default 60000, clamped 1000..300000) — availability across blips, in exchange
  for a bounded revocation delay *while the DB is down*. With a reachable DB,
  revocation is immediate either way. Operator commands:

  ```sh
  # Turn it OFF (the shipped default) or back ON: edit backend/wrangler.toml [vars]
  #   SESSION_FALLBACK_ENABLED = "false"   # off — strict fail-closed revocation
  #   SESSION_FALLBACK_ENABLED = "true"    # on  — bounded outage fallback
  # then deploy from a branch rebased on origin/main:
  # DO NOT. `docs/emergency-deploy.md:3,8` — the script is the ONLY sanctioned
  # way, and a bare deploy is unstamped, so deploy-watchdog.yml:73 classifies the
  # Worker as `rogue` and force-redeploys from main on its */15 cron.
  node scripts/emergency-deploy.mjs

  # Emergency, without editing the tree (overrides the var for this deploy only;
  # the next deploy from main reverts to whatever wrangler.toml says):
  # DO NOT — same reason. There is no sanctioned one-off var override; change
  # wrangler.toml and deploy, or use the emergency script.
  ```

  Off means the code path is not taken: with the var off, neither the fallback
  lookup nor the liveness recording runs at all (pinned by
  `backend/tests/sessionFallback.test.ts`).
- **`HOUZS_OWNS_2990` = `"true"`** in BOTH prod and staging (`backend/wrangler.toml`
  `:82` and `:315`, checked 2026-08-14). The cutover has flipped. This bullet used
  to describe only the `false` branch — *"while false, Houzs holds a read-only
  mirror of the `2990-` document namespace and the mirror guards refuse Houzs-side
  creates/edits"* — and never stated the live value, so a reader landed on the half
  that no longer applies. Every sibling bullet in this section states its value;
  this one now does too.
- **Staging is not a copy of prod**: its own Supabase project, its own queues and KV,
  no Analytics Engine binding, and `crons = []`. Bindings do not inherit into named
  wrangler envs — adding one to prod does not add it to staging.
- The Worker is stateless per request by necessity: `db/client.ts` builds a fresh
  postgres.js client per request because sockets cannot cross the request boundary.

## 9. Where to look next

- `docs/bugs/README.md` — the recurring bug classes, each with the check that now
  fails on it. The per-bug ledger was removed on 2026-09-15; the tag
  `archive/docs-2026-09-15` still holds every entry, and the README says how to read
  one. `docs/LESSONS.md` holds one short entry per serious incident.
- `docs/generated/route-capability-matrix.csv` — every mounted route with its full
  path, auth boundary, company boundary and gate. The `source` column is the
  declaring FILE only; run
  `node backend/scripts/generate-route-capability-matrix.mjs --locations` when you
  need the line number (line numbers are deliberately kept out of the compared
  artifact — see the script header).
- `docs/TESTING-RATCHET.md` — the measured coverage number for each area, which of
  them is enforced on a PR and which weekly, and the arithmetic that decided the
  split (instrumenting `src/scm/routes` costs the backend suite ~20s per test
  file). Read it before assuming an area is covered: §6 says which are thin and
  which of those is dangerous.
- `docs/PERMISSION-MATRIX.md`, `docs/ARCHITECTURE.md`, `docs/agents/operating-spec.md`.
- `docs/modules/sales-order.md` for the SO document flow in depth.
- `docs/modules/document-flow.md` — convert / cancel / re-convert rules for every chain (sales, purchase, stock, consignment, TMS): what a cancel frees and what blocks it.
- **`docs/modules/document-status-vocabulary.md`** — what WORD each document
  shows for its confirm step, which words deliberately differ because they name a
  different event, and why the delivery date is called what it is. Read it before
  adding a status label anywhere: `status-pill.ts` is the canonical map and is NOT
  the only copy — sixteen pages carry their own, which is how five spellings of
  one step survived to 2026-08-21.
- **`docs/autocount-integration-map.md` — START HERE for anything touching AutoCount.**
  There is not one connection, there are **four channels** with different directions,
  different credentials and different jobs, and treating them as one is how sessions
  conclude the wrong thing. It carries: which hostname writes and why the ZeroTier IP
  is refused by design; which of the six document types are CREATED versus CONVERTED
  and why DO/GR/IV/PI can never be created standalone; how a SKU crosses (translation,
  sofa decomposition, and `Desc2` as the only place a specification lives); what the
  5-minute drain does automatically and the four cases that will **never** be automatic;
  and a table of beliefs that were acted on and turned out false.
- 2026-08-13, the write-back was switched on and NOTHING reached the account book
  (`docs/LESSONS.md`). The finding worth carrying: a fact the ERP holds in two columns,
  the UI reads both, the write-back reads one (`supplier_sku`, the stock location, the
  salesperson).
- The legacy `it-houzs.dev` relay answers the public internet with **no key** on two
  routes, one of them ~52 MB of purchase history. OPEN, needs an owner action
  (`tasks/TODO.md`). Do not build on that relay.
- The AutoCount cutover ledger (tag `archive/docs-2026-09-15`) is the record of every
  row the go-live pushed into company 1. What bites: some imported documents carry
  `received_qty` but deliberately no GRN, and migrated GRNs and DOs carry
  `migrated_no_stock = true` and deliberately no inventory movement — posting either
  counts the same stock twice. The owner's cutover decisions: historical documents are
  NOT imported and whole-sofa stock is NOT imported. **Most gaps between AutoCount and
  the ERP are decisions — read that ledger's section 9 before "fixing" one.**
- The SCM vendoring record (what was vendored, when, with what caveats) is history
  in the tag `archive/docs-2026-09-15`; its temporary `/scm/<x>-v2` routes and native
  `pages/scm/` tree no longer exist.
