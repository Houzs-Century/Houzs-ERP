# Projects / PMS

The exhibitions-and-events ERP module: project list, calendar, venues, the
checklist/tasklist workflow, project finance (P&L), and the hard link from a
Sales Order back to the fair it was written at. Used by sales reps/directors,
ops/logistics, field crew (drivers, helpers, storekeepers), purchasers, and —
via public no-login share links — outside contractors and brand partners.

## Statuses and flow

- A project carries `stage`, `status`, and `archived_at`. Archiving withholds
  only the status dropdown control; every other action keeps its normal
  permission terms (do not gate other controls on `!archived`).
- Checklist items carry `status` and `review_status` (pending / pending
  review / rejected, etc.), gated per item by `required_perm` and/or
  `role_label`. Uploading to a gated, not-yet-in-review item auto-flips it to
  `pending_review` on either surface.
- Defect photo review is a two-stage, append-only action timeline per
  attachment with five statuses (owner 2026-11-20), one home for the stage
  machine + labels + buttons (`frontend/src/pages/projects/defectReviewer.ts`,
  `defectStage`). Stage 1 reviewer (region-split: Ops Exec for Pulau
  Pinang/Kelantan/Terengganu/Perak, else the Storekeeper Supervisor by position
  name) sets `done_clean` (cleaned — resolved), or `exchange` / `service` (both
  escalate to the purchaser). Stage 2 purchaser (Farra) sets `in_progress`, then
  `done` (resolved). Every button opens a remark box before it saves. Resolved =
  `done`/`done_clean`; purchaser lane = `exchange`/`service`/`in_progress` (+
  legacy `replace`); fresh = no action / legacy `ongoing`. Free-text column, no
  migration.
- A defect photo's remark is packed as `Model:` + `Reason:` in its attachment
  `caption` (`pages/projects/defectRemark.ts`); it renders under the photo for
  EVERY mobile viewer (`MobilePmsDefectActions.tsx`, not the hidden tasklist),
  with an inline thumbnail. A legacy free-text caption reads out as the reason.
- Stock transfers (`project_stock_transfers`) mirror into one checklist row
  per transfer (`notes = auto:stock_transfer=<id>`); confirm/unconfirm/delete
  re-sync or drop that row. A missing `transferred_at` defaults to today
  (MYT) at creation; existing NULL rows are left as-is.
- Venue on a Sales Order carries `venue_source`: `PMS | SHOWROOM | MANUAL |
  NULL`. Once `MANUAL` (a human edited it), automatic re-resolution never
  overwrites it.
- `scm.mfg_sales_orders.project_id` links an SO to the fair it was written
  at; nullable, no FK (cross-schema), resolved non-fatally at SO create time
  and never blocks a sale on failure.

## Permissions

PIC lists (desktop and phone) read `GET /api/projects/people`
(`requirePageAccess("projects.list")`): id, name, department and `selectable`
(active, not outsourced) of the active company's people; the lists show the
selectable ones in Sales departments. No
`users.read` needed.

Access is layered on **four independent axes** — do not conflate them:

1. **Page entry**, by POSITION, resolved in code by
   `backend/src/services/positionPolicy.ts` (keyed on position + department
   name, NOT the permission-matrix tables, which still exist but no longer
   resolve access for a positioned user). Default is **full access**; only
   Driver, Helper, Storekeeper, Storekeeper Supervisor, Calendar Viewer and
   the four Sales tiers are restricted — an unclassified position falls to
   FULL, never to none (anti-lockout). Enforced by `requirePageAccess`
   (`backend/src/middleware/auth.ts`; ranks `full=3, edit=2, view=1,
   partial=1, none=0`, default `minLevel="partial"`), mirrored by
   `frontend/src/auth/PageGuard.tsx`. A page-access level, even `edit`,
   **grants no write** on its own — nearly every route gated by it is a GET;
   the one exception is `POST /:id/read`.
2. **Row visibility** is COMPANY scope only. The former PIC/brand row-level
   ACL (`services/projectAcl.ts`) was **removed 2026-08-19** — within their
   active company, any non-crew user with projects page access now sees
   every project, regardless of PIC or brand.
3. **Write authority** is the flat role permission matrix
   (`backend/src/services/permissions.ts`): `projects.read`, `.chat`,
   `.checklist.tick`, `.write`, `.approve`, `.manage`, `.reminders`, plus
   `stock_transfer.approve`, `agreement.approve`, `projects.finance.view`,
   `stock_in.approve`. `projects.reminders` gates only the **Reminder view**
   (see below) — it is deliberately narrower than `.manage` (which BD Exec /
   IT Admin also carry) so a manager can be handed the cross-event chase-list
   without full project admin; Owner + Super Admin cover it via `*`. A bare
   `*` does **not** confer the four
   `EXPLICIT_APPROVAL_KEYS` (`projects.approve`, `stock_transfer.approve`,
   `agreement.approve`, and the stock-in equivalent) — those gate checklist
   tick/status/review explicitly.
4. **Within a visible project**, `backend/src/services/pmsAccess.ts`
   (`getPmsRole` / `getPmsAccess`) strips sections (e.g. FINANCIAL) by PMS
   role. `DIRECTOR_POSITION_NAMES` = `{Super Admin, Sales Director, Finance
   Manager}` + `*`, matched on **exact** normalised name (not a substring
   regex, to stop a rename silently granting director access). The frontend
   mirror is `frontend/src/auth/salesAccess.ts` and must stay in lockstep
   (test-pinned).
5. **Who may open a project** (New Project, and the fair re-assign beside
   Finance) is the member's **Can open projects** tick, `users.can_create_projects`
   (owner 2026-12-10), not a Role, Title or email; the `*` wildcard does not pass
   it. `canCreateEvent` in `services/pmsAccess.ts` is the authority, mirrored in
   `auth/salesAccess.ts`. Only someone ticked who holds `users.manage` may change
   a tick (`projectCreatorTickRefusal`), never on their own account.

Crew scoping is a separate, additional filter on top of all of this:
`CREW_SCOPED_POSITIONS` = `{Helper, Storekeeper}` forces `assigned_to_me` on
the project list; Driver is crew-scoped on the **calendar only**, not the
list. Holding `projects.write` escapes crew scoping entirely on both.

## Rules that must not break

- The CONTRACT row's 「Request payment」 (owner 2026-10-08) sends the row's own
  files as the payment request's bill — a PDF or an image only — with the
  event fixed; the row then lists its requests and their 欠正式单 state, and
  「补正式单」 sends a row file as the official invoice. The payable sections are
  one list on each side (`PAYABLE_SECTIONS` in
  `backend/src/scm/lib/pms-checklist-source.ts`, `PAYABLE_SECTION_NAMES` in
  `frontend/src/pages/projects/PmsRequestPayment.tsx`) — keep them equal.

- Venue resolution (`backend/src/scm/lib/venue-binding.ts`) has exactly
  three outcomes in order — PIC/attending PMS project whose period contains
  the order date, then showroom parking, then **nothing** — never a company
  default or first-venue guess; an unresolved venue must stay blank/unset,
  not invented, because it drives commission and exhibition P&L.
- A `MANUAL` `venue_source` (a human-edited venue) must never be silently
  overwritten by an automatic re-resolve.
- Money/finance fields on the project list are stripped **server-side**
  (`financeHiddenForUser`) before the response is built, for any caller who
  is not a finance viewer — never hidden only in the UI.
- Project activity has one money rule (`routes/lib/project-activity-visibility.ts`)
  for `GET /projects/:id`, `GET /projects/:id/activity` and the notification
  feed: finance, payment and `sales_report_add` entries are for finance viewers;
  sales-report chat messages and `sales_report_voided` rows are for whoever may
  save that event's report (`canSaveSalesReport`). A new activity action that
  carries money goes into that list.
- The P&L total query and its drill-down keep **separate copies** of the
  same filter fragment (`projectCostFrom`/`serviceCostFrom`); a filter added
  to one and not the other makes a drilled total disagree with its card.
- Cost-line company scope is the line's **project's** `company_id`, not the
  denormalised `project_finance_lines.company_id` copy (not reliably
  stamped) — filtering on the copy silently drops legitimate cost lines.
- `rawProjectCost` (P&L) must JOIN `projects` and require `archived_at IS
  NULL`, or an archived project's cost keeps reporting forever.
- Every project child table addressed directly by its own id (checklist
  item, finance line, attachment, defect, team row, stock transfer, etc.,
  with no `project_id` in the URL) must be scoped through
  `backend/src/routes/lib/project-company-gate.ts`
  (`refuseForeignChild`/`refuseForeignProject`, both answer 404) — do not
  assume "children are always reached through their parent."
- Venue, checklist-template and their child masters are per-company
  (`company_id` / `activeCompanySql`); creates must resolve the active
  company and refuse (`company_unresolved`, 409) rather than fall through to
  a column default that silently mis-assigns the row to the wrong company.
- A known venue-name alias must be added in **four places together**: the
  canonical-venue TS module, its PG migration function, the D1 parity file,
  and the backfill script — a DB trigger also re-applies it on any direct
  write, so a route bypass cannot reintroduce the alias.
- A crew POD for a Setup/Dismantle leg on the delivery run files its photos as phase photos and ticks the open "Setup Image" / "Dismantle Image" row; it never changes `stage` (scm/routes/delivery-job-progress.ts).
- A checklist item counts as **complete** for progress and the stage tracker
  when `status` is `done`/`na` **OR** `review_status = approved` — a gated
  document (3D Design, Display Floor Plan, Stock In/Out) is finished by approval
  and keeps `status = pending`, so reading status alone leaves an approved task
  stuck red. One rule, two homes that must agree:
  `backend/src/services/checklistProgress.ts` (`checklistRowDone`, feeds the
  progress % / section bars / mobile pipeline) and
  `frontend/src/pages/projects/checklistDone.ts` (`itemComplete`, the desktop
  stage stepper). Mirrors the My-Pending SQL `status='done' OR review_status='approved'`.
- Checklist-tick UI controls must gate on the **role-label badge**
  (`roleLabelAdmits`, shared by desktop and mobile), not on `projects.write`
  alone — a `projects.checklist.tick`-only holder (e.g. Purchaser) is
  restricted to tasks whose `role_label` admits their role.
- Whoever may attach a file to a task may also remove it — file-delete
  permission must mirror attach permission on every surface (desktop
  `TaskAttachmentRow`/`ChecklistRow`, and all three mobile gates).
- Public contractor/brand/region (`/t/`, by state) share links re-derive scope from the
  **token row** on every query (never trust a client-supplied flag), return
  only whitelisted columns, respect the `revoked_at` kill switch and stop one
  year after they were made (`services/shareLinkLife.ts`; Copy link then makes a
  new one); which
  floorplan task and whether money is exposed is decided by the route, not
  by a request parameter.
- The Fair/Sales Report is gated **per stage** (`so|do|invoice|pnl`):
  ordinary salespeople see none; Sales Director sees `so` only; "management"
  (a finance viewer who is not a Sales Director, or any
  `projects.finance.view` holder) sees all four stages.
- Shared PMS vocabularies (`pms-ledger-categories.ts`,
  `pms-reviewable-titles.ts`, `pms-project-status.ts`,
  `venue-binding.ts`) must stay the single source for their value↔label
  contract across desktop and mobile — each surface may keep its own visual
  styling, but never a second copy of the values/labels/matching rule.
- The in-project Sales Order panel (`Sales.tsx` `EntryPanel`, opened from
  `Projects.tsx` `ProjectSalesEntriesSection`) labels its Project field through
  `pages/projects/soloOrganizerMask.ts`: a **solo** event's organizer (the mall
  management) reads `SOLO` and the code is dropped, for everyone except
  `salesAccess.canSeeSoloOrganizer` (the Can open projects tick, below). An
  exhibition's organizer shows to everybody. Display-only — the stored name,
  the list, the calendar and the API still carry the organizer.
- The same Sales section also lists the Sales Orders hard-linked to the event
  (`scm.mfg_sales_orders.project_id`) via `GET /api/project-sales-orders/:id`
  (`routes/project-sales-orders.ts`; desktop `pages/projects/
  ProjectSalesOrdersBlock.tsx`, mobile `MobilePmsSalesOrders.tsx`): same read
  gate as the entries list, the SO module's own own/downline row scope
  (`scoped: true` marks partial totals), CANCELLED excluded, DRAFT counted,
  paid from the payment ledger via `so-outstanding.ts`. "Not yet opened" is
  the lump-sum `total_sales` minus the SO total — a comparison, not a count
  of slips.
- The event page's finance lines take Finance's money from the books
  (`scm/lib/event-books.ts`, read in `services/projectFinanceLines.ts`): posted
  GL legs tagged to the event, plus payment-voucher lines that are CHECKED but
  not yet approved (`readCheckedVoucherLegs`, owner 2026-10-19 「改成 pv
  checked」; shown as "PV-… (checked)"). A row the books fill replaces its typed
  and auto lines; a rejected voucher drops out and the typed figure returns; AP
  invoices still count from Post. Exception: Transport Setup & Dismantle = its bills PLUS the in-house setup / dismantle trip charge for trips from 2026-09-01 (`scm/lib/fair-trips.ts`, the Logistics P&L's own trips).
- The event P&L is TWO P&Ls (owner 2026-10-16; `services/eventPnl.ts`, inputs
  `services/eventPnlInputs.ts`, detail field `finance_pnl`): BY TOTAL SALES (sales
  lines, else the Total Sales box, else the orders' total) and BY SALES ORDERS
  (the opened, uncancelled orders — drafts included, as the SO block counts —
  at their own cost buckets). COGS by Total Sales = a typed COGS, else the
  orders' cost ratio × Total Sales. Rental / Setup / Transport S&D / Others are
  shared. Transport Fee / Commission / Merchandise = Finance's books, else a
  typed line, else the brand rate card % of THAT column's sales (boost on that
  column's GP%); the stored `auto_source` lines are not counted. Desktop
  `EventPnlTable` shows both; the phone P&L tiles read `by_sales` and a By Sales
  Orders line. The Projects list fills its finance columns (Rental, Revenue,
  COGS, GP, NP — `fin_*`) from the same Total Sales P&L for a caller who may see
  finance (`services/eventPnlBatch.ts`, one read per input for the page;
  `readEventBooksMany` = posted legs + checked vouchers, the event page's two
  reads); a failed read leaves the list's own SQL figures.
- The Financial Snapshot's By Total Sales column is three layers per line (owner 2026-11-18;
  `services/eventForecast.ts`, reads `eventForecastLoad.ts`): the event's actual, else its typed
  Forecast (`project_forecast`, `PUT|DELETE /api/project-forecast/:id/:line`, `projects.write` +
  finance viewer), else - until the event ends, or always for events starting 2026-11-01 on - the
  ACTUAL of the latest earlier event with the same company, organiser, venue and brand (trimmed,
  case-insensitive, as `project-venue-join.ts`). Transport Fee, Commission and Merchandise take that
  event's RATIO to the shown Sales, not its amount; COGS and fixed costs take its amount. No such
  event = no layer, never another venue. Totals add the shown lines and flag estimates. Project
  Overview layers its column the same way and splits totals Actual / Forecast / Last event; that
  event's Expo Map files show read-only in this event's EXPO MAP section until its own Filled Floorplan has a file.
- A Showroom project (type slug `showroom`, owner 2026-12-09) is one ongoing project per showroom, no
  end date. Its orders = the orders linked to it + the company's orders linked to NO project sold at its
  venue (trimmed, case-insensitive) from its start date, read that way and never re-linked
  (`scm/lib/showroom-project.ts`); its venue also matches every former name of its store (`scm/lib/venue-renames.ts`). Renaming a
  store in Project Maintenance > Venues renames, in that company and one transaction, its Showroom
  projects and the Venue name of its showroom warehouses, and records the old name
  (`project_venue_former_names`); orders and fairs keep theirs (`scm/lib/venue-rename.ts`, owner
  2026-12-10). Project Overview shows it one row per month (`services/showroomMonths.ts`:
  orders by order date, costs by entry date, no rate card / forecast / last event). It is not a fair:
  the fair pickers and detection, last event, setup / dismantle lists, the in-house setup / dismantle
  trips and the Logistics fair income (`scm/lib/fair-trips.ts`) and the Venture Sales Attending
  push leave it out. Create one with `backend/scripts/create-showroom-project.mjs` (plan / apply).
- The evening sales report (one bill per line: booklet no, amount, salesperson;
  a "+ N(T)" transport or "(D)" disposal tail is kept apart) is DERIVED from the
  project chat on every read — notes by the every-event tier (the Owner
  position, Ummu, Vivian, Wei Siang, Loo Wen Wei, a Sales Director, the Finance
  Manager) or by that event's Sales Attending and PIC; a Sales Person posts only
  where they stand (`canSaveSalesReport`; the per-event half reaches the chat as
  `can_save`), newest message winning per booklet number
  (`GET /api/project-sales-bills/:id`, `routes/project-sales-bills.ts`; parser
  `scm/shared/sales-report-parse.ts` mirrored to the frontend; rules in
  `routes/lib/sales-report-bills.ts`). Void = archive the note (`POST
  …/void/:activityId`, trail row `sales_report_voided`). A summary's Total line
  IS Total Sales: set on post, and an empty Total Sales (null or 0) is filled from
  the latest summary when a finance writer opens the event; a set figure is never
  overwritten on view; voiding the summary it came from puts back the latest one
  left (or empties it). Day lines that differ are shown, never used. Bills match orders
  by booklet number (SO `customer_so_no` / `ref` tokens); one under another event
  counts as opened, is listed with that event, and its rep is noticed on post
  (`…/notify`, `source=sales_report_fair_mismatch`). The red amount beside a
  name under Sales Attending is that rep's bills not yet opened.
  `public.project_sales_bills` is unused (see tasks/TODO.md).
- Sales Attending picks from the Sales Team roster (`sales_reps`, auto-made for
  Sales-department logins). `GET /projects/sales-rep-options` also returns
  `others`: active staff of the company not on it; adding one (`POST
  /:id/sales-attendees { user_id }`) puts them on the roster without changing their
  department (`ensureSalesRepForUser`, owner 2026-10-19).
- `GET /projects/attachments/:key` streams from the shared `POD_BUCKET`, so the key
  is checked first (`refuseForeignAttachmentKey`, `routes/lib/project-company-gate.ts`):
  a key another module writes (`mail-outbox/`, `mail/`, `hr-punch/`, `user/`,
  `memos/`, `assr/`, `announcements/`, `fleet/`, `branding/`) is 404; a
  `projects/<id>/`, `project-phase-photos/<id>/` or `task-attach/<itemId>/` key must
  be in the caller's company. A new `POD_BUCKET` writer outside this module must add
  its prefix there; `backend/tests/projectAttachmentKeyGate.test.ts` fails until it does.
  It is then answered only to somebody who may open the record (`refuseProjectFileKey`):
  the Projects page or a crew seat; crew-only staff their own events plus Defect List
  pictures; `ledger-` / `payment-` files need the finance / payment right; a `slips/`
  key only when filed as a phase photo. A phase photo or public schedule / plan file
  must sit in that event's own folder, with a type the upload route takes.
- Project activity ALERTS (bell Updates, browser pop-up, list dots: `GET /api/notifications?unread=1`, `unread_by_project`, `total_unread`) reach only people ON the project (PIC, sales attending, setup / dismantle driver or helper by id or crew name, checklist item owner), plus every project for a role that names `projects.manage` (`*` alone is not the desk). `alertProjectsCondition` in `routes/notifications.ts`; reading the project and its activity is not narrowed. The phone reads the same feed (`NotificationsProvider` in `auth/AuthGate.tsx`, around both shells): Profile > Notifications, under Updates; a row opens the project.

## Gotchas

- `project_checklist.due_offset_days` is bigint: cast it to integer in date arithmetic. Spec-strip saves go through `pages/projects/saveProjectPatch.ts`, which shows the refusal and reloads.
- Calendar/list filters persist so a project round-trip does not lose them.
  Desktop calendar + list use `useStickyFilters` (URL ↔ sessionStorage, keyed
  `filters:<page>:u<user>:c<company>`); the **key allow-list must include every
  filter param** (a param that is read/set but not listed is silently dropped —
  that was the `status` bug). The projects-calendar scope and the mobile
  calendar (`useIdleSessionFilter`, non-URL state) carry a **1-hour idle TTL**:
  the filter clears an hour after the last change, not on mere navigation, and
  logout sweeps `filters:*` (AuthContext) — owner 2026-09-30.
- Calendar search covers ALL dates: Previous / Next match and the match list read
  `GET /api/projects/calendar/search` (capped at 300, says so when cut); visibility
  is shared with the month feed via `routes/lib/calendar-visibility.ts`. Its match
  rule mirrors `projectMatchesCalendarFilters` (frontend) - change both together.
- Do not reintroduce PIC- or brand-based row filtering — that ACL
  (`projectAcl.ts`) was deliberately deleted 2026-08-19; row visibility is
  company scope plus crew scoping only.
- Do not read `projects.read` as "can view the Projects tab" — it actually
  gates `/api/finance/pnl`, inbox filtering and the phase-photo read; the
  tab itself is gated by the page-access key `projects.list`.
- Do not treat `stock_transfer.approve` as functional — it has no live
  reference. `agreement.approve` is live (grants WF_SENSITIVE section
  visibility); do not assume the two behave the same way.
- Do not grant `projects.write` to a crew position casually — it silently
  escapes that user's crew scoping on both the list and the calendar.
- Do not key the defect-review reviewer on anything but the Storekeeper
  Supervisor **position name** (plus the Ops Exec role for the four
  region-split states) — reassigning that person to a different position
  silently strips their reviewer access everywhere.
- Do not AND `!archived` into a mobile action gate — only the status
  dropdown should be disabled on an archived project; every other control
  keeps its normal permission check.
- Do not add a new director/staffing "My Pending" lane without the
  `CONTRACT_CLEAR` gate (project's CONTRACT section has no open item), or
  every far-future imported event floods that queue.
- Do not hand-roll a second copy of a shared PMS vocabulary or matching rule
  per surface — four such drifts (category labels, reviewable-title
  matching, status/payment-pill labels) have already shipped visible
  mismatches between desktop and mobile before being unified.
- Do not assume `getProjectDetail` is cheap — it issues roughly 16 fully
  sequential queries with no `Promise.all`; this is the module's largest
  backend hotspot and is not yet on the perf-plan tracker.

## Where the code is

- Desktop: `frontend/src/pages/Projects.tsx` (all PMS views except
  maintenance — 12k+ lines, grep to the symbol you need rather than reading
  it whole), `frontend/src/pages/ProjectMaintenance.tsx` (masters),
  `frontend/src/components/ProjectChat.tsx`, `ProjectGantt.tsx`,
  `PnlCalendar.tsx`. Public share pages: `frontend/src/pages/
  ContractorCalendar.tsx`, `ShareCalendar.tsx`.
- **Reminder view** (owner/admin chase-list, owner 2026-09-30):
  `frontend/src/pages/projects/OutstandingReminders.tsx` — the third mode of
  the Project List `Cards | Table | Reminder` toggle, shown only to
  `projects.reminders` holders. Pulls every incomplete checklist task from
  `GET /api/projects/outstanding-tasks` (one payload) and slices it
  client-side by task / status / month / group-by (Organizer · Owner · Sales
  PIC), then copies a paste-ready WhatsApp reminder per group or for all
  groups — clipboard only, no `wa.me` / personal numbers. Grouping + message
  formatting are pure functions unit-tested in `OutstandingReminders.test.ts`.
- CONTRACT row 「Request payment」: `frontend/src/pages/projects/PmsRequestPayment.tsx`
  (button, the row's requests) and `PmsRequestModals.tsx` (the pick-the-bill
  and 补正式单 dialogs, loaded on first use, in the SCM shell's providers).
- PMS agent pages: `frontend/src/pages/SetupInvoiceFill.tsx`,
  `ScheduleReconcile.tsx`, `FairReportFill.tsx`,
  `frontend/src/pages/scm-v2/FairReport.tsx`.
- Mobile: `frontend/src/mobile/MobilePMS.tsx` (list, detail, checklist, crew,
  photos, defects — single file, no separate detail file), `MobileCalendar.tsx`,
  `MobileFairReport.tsx`, `MobilePmsDefectActions.tsx`,
  `MobilePmsFloorPlanTiles.ts`, `MobileEditProjectSheet.tsx` (the detail-header
  Edit control — name/booth/venue/organizer/start/end on one sheet, gated by
  `canWrite && access.canEdit`, saved through the same project PATCH).
- Backend routes: `backend/src/routes/projects.ts` (~90 routes — see
  `docs/generated/route-capability-matrix.csv` for the full inventory),
  `projectsOutstanding.ts` (the Reminder view feed
  `GET /api/projects/outstanding-tasks`, gated `projects.reminders`; its own
  file, mounted before the projects router so `/:id` cannot swallow it),
  `projects_print.ts`, `finance.ts`, `notifications.ts`,
  `publicContractorCalendar.ts`, `publicBrandCalendar.ts`, `publicRegionCalendar.ts`, `brandShare.ts`, `regionShare.ts`,
  `backend/src/scm/routes/reports.ts` (Fair/Sales Report).
- Backend services: `backend/src/services/projects.ts`, `outstandingTasks.ts`
  (Reminder view query), `auth.ts`,
  `positionPolicy.ts`, `pmsAccess.ts`, `projectGates.ts`, `contractorShare.ts`,
  `brandShare.ts`, `regionShare.ts` (region keys and states), `shareCalendar.ts`, `permissions.ts`,
  `agents/fair-report-parse.ts`, `agents/schedule-reconcile.ts`.
- Backend libs: `backend/src/scm/lib/venue-binding.ts`, `canonical-venue.ts`,
  `canonical-state.ts`, `fair-report.ts`,
  `backend/src/routes/lib/project-company-gate.ts`.
- Shared frontend vocab/auth: `frontend/src/auth/salesAccess.ts`,
  `PageGuard.tsx`, `roleLabelAdmits.ts`, `crewScope.ts`,
  `frontend/src/vendor/scm/lib/pms-ledger-categories.ts`,
  `pms-reviewable-titles.ts`, `pms-project-status.ts`.

## Reporting chat messages

Messages by other people carry Report links, and a first post asks for the chat rules: `docs/modules/content-reports.md`.
