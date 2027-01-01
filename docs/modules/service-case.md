# Service Case (ASSR)

After-sales service cases from intake to close: complaint capture, repair
pipeline, supplier/logistics coordination, and the customer/supplier/survey
portals. Used by Service Admin, Logistic Admin, and Sales (their own/raised
cases). Table `assr_cases` lives in the `public` schema, not `scm`; all
endpoints are under `/api/assr` plus the token-gated portals.

## Shared links

The case screen makes customer, salesperson and supplier links, and "Stop this link" (desktop `components/assr/StopPortalLink.tsx`, phone `mobile/MobileCaseLinks.tsx`, words in `lib/assrPortalLinks.ts`) ends them: `DELETE /api/assr/:id/track-link` ends every customer and salesperson link of the case, `DELETE /api/assr/:id/supplier-link` every supplier link. Both need `service_cases.write`. On the supplier page a supplier can accept the job, send a quote, write remarks and add photos; the stage is moved by Houzs only.

## Statuses and flow

Every case now runs the full **7-stage pipeline** (the old 5-stage
internal-resolution shortcut was retired 2026-09-04 — an in-house repair also
collects/returns/QCs the item):

1. `pending_review` (Review)
2. `pending_solution` (Solution) — Solution now runs BEFORE Verification
3. `under_verification` (Verify)
4. `pending_supplier_pickup` — stage renamed **"Pickup / Return"**
5. `pending_item_ready` (Pending Item Ready)
6. `pending_delivery_service` (Delivery) — owned by Logistic Admin
7. `completed` (Completed) — system-set

`voided` is an **eighth, terminal alt-outcome** (case ruled invalid /
not-warranty), parallel to `completed`, never a pipeline step — it has no row
in the ordered stage table but is a legal value everywhere else. Both
`completed` and `voided` stamp `closed_at`; only `completed` stamps
`completion_date`. Moving a case from either back onto a working
stage clears both stamps (`closeStampsCleared`). Completion sends the customer no
email (the CSAT survey send was removed for everyone, owner 2026-12-11; this
supersedes #6516's AI-only survey suppression). The `/survey/:token` portal still
exists but is no longer linked from any completion email.

A crew POD on the delivery run (scm/routes/delivery-job-progress.ts) attaches its photos as `completion`, stamps that leg's actual date (`assrLegDoneSql`: Delivered on the board, "Delivered <date>" on the case, `leg_delivered` on the timeline) and makes one move, only from the leg's own step: pickup -> Pending Supplier Pickup, inspection -> QC Issue Result, delivery (Delivery stage) -> completed (via `transitionStage`, shared with the manual close; no email). The board's first-trip delivery leg marked Delivered closes the case the same way (`writeAssrLegStatus`, G5 owner 2026-12-10: completed when still `pending_delivery_service`); every other board leg-mark (other legs, other statuses, other stages, extra trips) stays leg-only.
Houzs Connect stage signals (`services/assrConnectSignals.ts`, no customer message): every leg marked done (crew POD or the board, trips 2..N included) fires `Service Leg Completed`; `transitionStage` into `completed` or `voided` fires `Service Case Closed`. Recorded and tried again when Connect does not answer (see system-health.md); phone required, silent without Connect.

Sub-statuses exist inside two stages only: Under Verification
(`pending_inspection` / `qc_issue_result`); Pickup/Return has **three** legs —
enters on `pending_customer_pickup` (collect from customer), then
`pending_supplier_pickup` / `pending_supplier_return`.

`mark-opened` auto-advances `pending_review → pending_solution` on first open
(no-op otherwise). **"Open"** (backlog/aging/SLA/escalation) means neither
terminal stage AND not archived — both terminal stages must be excluded, not
just `completed`.

Stage target days are snapshotted on the case (`stage_target_days`) and its open
`assr_stage_history` row when it enters a stage. Saving a target in Service
Maintenance (priority cell, or the active Lead Time profile) re-reads it for
the open cases already in that stage (`reapplyStageTargets`), so "overdue"
follows the new SLA at once.

## Permissions

- `service_cases.read` / `.create` / `.write` / `.manage` / `.approve`.
- **Assignee names** `GET /api/assr/people` (`requireServiceCaseAccess`): id,
  name, department and `selectable` of people holding a grant for one of the
  caller's companies; nothing else. Leavers and outsourced positions are not
  selectable; their names stay on the case history. The pickers and
  the assigned filter use it (`hooks/peopleReads`), so none of them needs
  `users.read`.
- **Read + create admission** (`requireServiceCaseAccess`): passes if the
  caller holds any listed permission, **or** holds any company grant
  (`holdsAnyCompanyGrant`), **or** is a director. Not job-title based.
- **Every mutation/manage/approve route**: plain `requirePermission`, except
  adding a note and uploading attachments, which also accept `.create` (staff
  who only log cases can still add notes and photos).
- **Row visibility** (list/detail/aggregates): `*`/`.manage`/director sees
  everything; everyone else is scoped to their reporting subtree via
  `assrVisibilityPredicateSql` — an ERP-native-SO case keys on
  creator/assignee/salesperson id in the subtree; an AutoCount-mirror or
  unresolved-SO case is visible to anyone the **company** predicate admits
  (no agent test). `assr_case_access` is a 6th arm granting named staff
  (+upline) visibility without taking an assignee/salesperson slot.
- **Order search at intake** (`GET /api/assr/search-so`, desktop and phone):
  service staff search every order of their companies. A salesperson (not
  `manage`, a director, `scm.so.view_all` or ticked to see every salesperson's
  orders) gets ERP orders by the Sales Order list's rule (own, downline,
  shared, open to all) and AutoCount orders carrying their own or downline's
  name; any other AutoCount order appears only for its whole order or reference
  number, without the phone (`services/assrOrderReach.ts`). `POST
  /resync-so/:docNo` answers them with the number only; it works while
  `AUTOCOUNT_SYNC_DISABLED` is on (that stops only the scheduled pull).
- `GET /api/assr/lookup-items/:docNo` answers 404 for an order of a company the
  caller is not granted.
- A case id in the path is digits only; anything else that starts like a number
  is 404. Archiving a file or note, and changing a file's customer visibility,
  need the caller to see that case.
- `/my-cases` answers "did I raise or am I named on this" — `created_by` in
  subtree OR legacy `sales_agent` text match — a different, narrower question
  than the main list.

## Rules that must not break

- Any reader of `assr_cases` must import `assrCompanySql`, never hand-write
  the company predicate — it has drifted/been missed at least three times
  (global search, the Delivery Planning board).
- The JSON detail route and the printable route must both apply company scope
  AND visibility scope explicitly — an **unresolved** scope (`undefined`,
  pre-migration/cold start) skips the check; an **empty** scope (`[]`, no
  grants) must 404. Never collapse the two.
- A case's `company_id` is stamped at CREATE from its order, not the creator's
  switcher (owner 2026-10-05): `scmSoCompanyId` matches `doc_no` OR
  `linked_ac_docno`, else reads the number (`HC-SO-`/`SO-<digits>` = HOUZS,
  `2990-SO-` = 2990, via `docPrefixForCode`). Only a non-order doc (display
  stock, free text) falls back to the switcher. Editing `doc_no` re-stamps it
  the same way (`patchAssrCase`); a non-order doc keeps the company.
- `complained_date` is server-stamped at create and immutable after —
  deliberately absent from `PATCH_FIELDS`.
- `items[]` is NOT required at create — a case need not be about a defective
  product. Create refuses a duplicate open case for the same
  `item_code`+`doc_no` (409 `duplicate_open_case`). The warning (here and on `GET /api/assr/so-cases/:docNo`) reaches every asker; complaint text, customer name, item and raiser go only to someone whose order list shows the order or who may open that case (`openCasesForAsker`).
- Completing a case opened from a driver's Problem (delivery-to-invoice switch on) counts that delivery as delivered and runs the order's invoice (`onServiceCaseCompleted`; it never blocks the completion); see `docs/modules/delivery-invoice-flow.md`.
- A crew report (Problem, or "Delivered with issue" at POD / job stop) opens no case by itself. The office button on Delivery Problems, the DO and the SO (desktop and phone) and in the Last Mile drawer opens the New Service Case form filled from it: `GET /api/assr/delivery-issue/:id` reads only, and Cancel leaves nothing. Create Case posts that form to `POST /api/assr` with `delivery_issue_id`; `createCaseForDeliveryIssue` (`scm/lib/delivery-issue.ts`) keeps the report's own order, DO and company, links the case and files the photos as `complaint`. A `delivery_issue_id` without the form answers 400 `case_form_required`. The category is the active Service Maintenance entry that matches the report by name, then by slug (`deliveryIssueCategory`: damaged -> Handling damage, wrong item -> Incorrect Item Delivered, missing part -> Missing / Short Items, else Others).
- Back on a case returns to the page it was opened from, named on the button ("Delivery Problems", "Delivery Order", "Sales Order"); opened any other way it goes to the case list. "Opened from <DO>" in its header is `opened_from` on the detail read.
- `service_category` is an ARRAY join table — every save must send the
  complete list; `PATCH` rewrites the join rows from exactly what it is
  given, so a partial list silently deletes categories.
- The SO-search access gate is `holdsHouzsCompanyGrant`, not a job-title
  string match.
- The attachment stream sends `X-Content-Type-Options: nosniff`.
- The escalation cron's "open" predicate (`assrOpenStageSql`) must exclude
  both terminal stages and archived cases, or a closed case keeps escalating.
- Who is copied on a case they do not own comes from ONE definition,
  `loadAssrManagers`: active, unmuted `service_cases.manage` holders, except
  roles named `IT Admin...`. An IT Admin who IS the assignee still gets that
  case's alert.
- **The three SLA alerts and the daily digest are IN-APP notices, not email**
  (2026-12-25, `docs/bugs/0947-timer-reminders-spent-nine-tenths-of-the-email-quota.md`).
  They go through `postPersonalNotice` with source `service_case_sla` /
  `service_case_sla_digest`, and surface on the unread dot, the Profile badge
  and the Announcements screen, same as `assrNotify.ts`. WHO is told is
  unchanged: the assignee, and the managers above only when there is no active,
  unmuted assignee. Grouped one notice per (recipient set, event), so one scan
  is one banner item however many cases fired. A breach is category `WARNING`;
  the half-time and approaching-breach timers are `GENERAL`.
- The daily digest runs at 10:03 and 10:33 MYT, in the `3,33` cron slot; the
  second run posts only if that day has no digest notice yet.
- **Escalation is an in-app notice** (`assrEscalation.ts`, more than 24 h past
  the deadline): the assignee AND the assignee's direct manager; no active,
  unmuted assignee = `loadAssrManagers`. One notice per set of people per run.
- **Weekly status WhatsApp** (`assrWeeklyStatus.ts`, Monday 10:00 MYT, switch `scm.assr_weekly_status` = off / pilot / on): one message per open case with a phone, unless the customer was contacted in the last 7 days. Contacted = a message sent from Delivery Planning that Connect accepted (service arrangements included), or an answer Connect reported back. Not counted: the silent contact sync, a failed send, this job's own message, and what `scm.wa_message_log` does not hold (`Service Case Received`, a reply typed in the chat).
- `order_pos` (read-only, merged: the SO's raised purchase orders) must never
  be confused with `po_no` (the case's own service PO — hand-edited or
  `generate-po`, refuses once set).
- `order_dos` (read-only, detail route only, `services/assrOrderDos.ts`) =
  the SALES ORDER's delivery orders with each one's delivery date
  (SCM `delivered_at` → `do_date`, else AutoCount mirror `doc_date`), shown
  as "DO No" / "Delivery Date" on the Customer card (desktop
  `components/assr/CaseDocChips.tsx`, mobile `MobileCaseDocChips.tsx` +
  `MobileMyCaseDetail.tsx`, one reader `assr/order-delivery.ts`). It is NOT
  the case's `do_date`, which is the SERVICE delivery leg's date.
- `service_trips` (read-only, detail route only, `services/assrServiceTrips.ts`) = every arranged inspection / pickup / delivery trip (trip 1 from the case columns, trips 2..N from `assr_case_legs`, cancelled ones included) with the driver, helper 1 / 2 (name + phone, never the IC) and lorry of the fleet trip it rides (`echoAssrCrew`, the board's own resolver) and that trip's POD from `scm.job_progress` (on the way / arrived / completed, notes, and only the photos filed live on the case, so each opens through `/api/assr/attachments/:key`). Shown as "Delivery Information" (desktop `components/assr/CaseDeliveryInfo.tsx`, mobile `MobileCaseDeliveryInfo.tsx`, one reader `assr/service-trips.ts`).
- The list / export search finds a case by DO number from the same sources as
  the DO No column (`findOrdersByDoNumber`): the case's own `delivery_order`,
  the SO's AutoCount `transfer_to`, a mirror DO on the case's Ref (placeholder
  refs never match), and SCM DOs scoped to the caller's companies.
- The list / export search also finds a case by the PO column: the case's own
  `po_no` and the SO's non-cancelled Order POs (the SO list's `so-list-po-search.ts`).
- The pre-auth form-intake endpoints scope strictly by the caller's **secret**
  → company mapping; an unmapped secret 503s, it must never fall back to "no
  predicate" (that would leak both companies' PII).
- A logistics leg reaches the HC Delivery sheet ONLY when its own-team marker
  AND its date are both set: inspection (`inspection_by='own'` +
  `inspection_visit_at`), pickup (`pickup_by='customer'` + `customer_pickup_at`),
  delivery (`delivery_by='own'` + `do_date`), from EVERY company: the sheet
  feed is the one deliberate exception to `assrCompanySql` (owner 2026-10-01,
  Service Cases are not split by company). Supplier / 3PL / unset legs never
  sync. `GET /api/delivery-sheet/assr-legs` is the own-team-gated feed
  (`delivery-sheet-assr-feed.ts`); the Delivery Planning board is deliberately
  NOT gated (it shows every dated leg), so board and sheet differ on purpose.
- **Repeated board trips (多次 pickup / inspection / delivery, owner
  2026-12-08)**: each of the three customer-facing legs may run more than once
  and shows as its own numbered board row. Trip 1 stays in the `assr_cases`
  columns (sheet / WhatsApp / case form / POD unchanged, no backfill); trips
  2..N are rows in `public.assr_case_legs` (`seq` minted MAX(seq)+1 per
  `assr_id`+`leg_type`), reshaped onto the board row shape by `synthExtraLegCase`
  so the ONE existing leg builder renders them. All SQL + helpers live in
  `scm/lib/assr-extra-legs.ts`. Leg key: trip 1 is the bare `jobKind`, an extra
  trip is `jobKind#seq` (`formatLegKey` / `parseLegKey`) — so every existing crew
  job / POD / sheet row is untouched; the board row key (`so_doc_no`) and
  `rowIdOf` append the same `#seq`, and crew identity uses `assrSeqOf` / `jobRefOf`
  (`vendor/scm/lib/delivery-job.ts`, shared desktop + mobile). Reads are
  company-scoped once (`assrCompanySql`, never re-derived); every write keys a
  SINGLE row by `(id, assr_id)` so a sibling trip is never touched. Add a trip
  via `POST /api/scm/delivery-planning/assr/:id/legs` on the BOARD router (not
  `/api/assr`): the board has already proved company scope, same reason as the
  crew "Delivered with issue" case. An extra trip's POD / board-mark stamps only
  its `assr_case_legs.actual_date` and NEVER moves the case stage or closes it —
  trip 1 alone drives the 7-stage pipeline. Only these three legs repeat;
  supplier trips keep their own Supplier Returns rounds.
- **Customer address** is in the SO's shape (owner 2026-11-17): lines `addr1..addr4` on `assr_cases` + Postcode / City / State in `assr_case_address` (1:1, same 100-column reason as the QC notes; `services/assrCaseAddress.ts`). Create and every SO No. change fill the whole block from the SO (`services/assrSoContext.ts`: ERP order = street lines + its postcode / city / state; AutoCount mirror = its four lines, postcode / state lifted out of them) unless the PATCH sent any part of it. Edited with the SO form's cascade (`components/assr/CaseAddressFields.tsx`, desktop and phone): two lines only, line 2 showing what `addr3` / `addr4` still hold (`shared/address-two-lines.ts`); `scripts/fold-address-lines.mjs` folds them into postcode / city / state / line 2. Every reader prints through `scm/shared/assr-case-address.ts` (frontend twin byte-identical), which never names a postcode / city / state the lines already hold. Delivery Planning / HR trips / the delivery sheet prefer the case's own postcode / state, then its lines, then the linked SO. `location` (the branch) is NOT derived from State.
- **Customer phone** is edited with the country picker (`components/assr/CasePhoneEdit.tsx`, phone `EditableAcc` type `phone`, both on `PhoneInput`) and stored E.164. The WhatsApp sends run `normalizePhone`, which treats a number without `+` as Malaysian, so a foreign number must carry its country code.
- **Pickup tracking** on Pickup / Return (HC-0129): `pickup_status` (pending / scheduled / completed), `actual_pickup_at` (never later than today; the planned date goes in Scheduled Pickup), `pickup_pic` and `item_location` (both typed text, max 120; old location codes customer / warehouse / supplier still display as labels). The Scheduled Pickup Date (ETA) is `customer_pickup_at`, not a new column. Rules live in `scm/shared/assr-pickup-tracking.ts` (frontend copy byte-identical). The step shows numbered sections: 1 Pickup Details, 2 Item Tracking (`components/assr/PickupTrackingFields.tsx`), 3 Supplier Service / Return (one tab per trip, current open; `expected_return_at` is the supplier's ETA, not mirrored to the case), 4 Handover Documents. Mobile mirrors it in `MobileServiceCase.tsx` + `MobileFactoryTrips.tsx`.
- **Pending Item Ready** shows 4 sections (`components/assr/ItemReadyFields.tsx`, phone `mobile/MobileItemReady.tsx`): 1 supplier DOs (`assr_return_dos`, several per case, `/api/assr/:id/return-dos`; a DO's received date fills the current trip's `returned_at` only while it is empty), 2 QC inspection (`qc_inspected_at`, `qc_by` typed text, `qc_findings`, stored 1:1 in `assr_case_qc_notes` via `services/assrQcNotes.ts`, not on `assr_cases`, same 100-column reason as the verification notes; QC Result is the current trip's `qc_result`; Action Required is `inspection_result`), 3 current trip read-only, 4 QC report attachments.
- **Supplier (creditor) auto-fill** (HC-0130): resolved when the case is created (awaited, so it is set at Review) and when `item_code` changes: the PO raised from the case item's SO line (`creditor_source='po'`), else the SO item's main bound supplier in `supplier_material_bindings` (`'so'`; several suppliers and no main = left blank), else blank for a manual pick (Farra's rule; AutoCount MainSupplier is not used). A manual pick (`'manual'`) is never overwritten; "Resolve now" forces a re-resolve. A case whose SO line is not in the ERP (old AutoCount-only orders) keeps its current supplier and source ("SO not in the ERP; supplier kept"). `services/assrOrderPos.ts`, `services/stockItems.ts`.
- **Verification findings** (HC-0133): `inspection_findings` and `next_action` (free text, logged on the timeline like other notes) and `pending_with` (free text, typed by staff; not logged) sit under the root cause, which now shows before an Outcome is picked. Stored 1:1 in `assr_case_verification_notes`, NOT on `assr_cases`: the list / detail read `c.*` plus joined columns and the D1 test mirror caps a result set at 100 columns, which those reads had reached. `services/assrVerificationNotes.ts` splits the keys off the PATCH and the detail route merges them onto `case`. The text check lives in `scm/shared/assr-verification-fields.ts` (frontend copy byte-identical). Desktop `components/assr/VerificationFindingsFields.tsx`, mobile rows in `MobileServiceCase.tsx`.
- **Supplier returns (返厂)** are rows in `assr_supplier_returns` (`round_no`
  1..N, added freely; an archived trip keeps its number, never reused). The list
  is the source of truth for each trip's out/back dates; the case's
  `supplier_pickup_at` / `items_ready_at` MIRROR the current (highest `round_no`)
  row via `reprojectLatestSupplierReturn` — the Delivery board + HC sheet read
  those two columns, so never write them directly, edit the trip in the Supplier
  Returns list (the Item-Ready InspectionCard shows the return date read-only so
  the two can't drift). Adding a return on a completed/voided case reopens it
  onto `pending_supplier_pickup` (clears `closed_at`). Endpoints:
  `POST`/`PATCH`/`DELETE /api/assr/:id/supplier-returns` (`service_cases.write`,
  under the `enforceCaseScope` `/:id` guard). `qc_receipt_date` stays a
  Verification-stage field, NOT a supplier-return date.
- **Each supplier return has its own document number** `ref_no` =
  `SVC-RTN-YYMM-NNNN` (MYT month), minted through `services/documentRefs.ts`
  (registry `document_refs`, `entity_type='assr_supplier_return'`) on the
  shared `scm.next_doc_no_n` counter. Numbering never blocks saving a trip:
  a trip left unnumbered is numbered on the next `listSupplierReturns` read.
  Removing a trip VOIDs its number in the registry; it is never re-issued.
  Its paper is the Supplier Return Note: `GET /api/assr-print/:id?variant=supplier&round=<trip id>`
  (Print on each trip, desktop + mobile, path from `returnNotePath`).
- **Case number** `ASSR/YYMM-NNN`: month in MYT, number from
  `scm.next_doc_no_n` floored at the month's live max (`nextAssrNumber`); the
  unique index on `assr_no` + the create retry stay as the backstop.
- **Service PO number** `APO/YYMM-NNN` (`POST /api/assr/:id/generate-po`) and the
  **hand-added supplier code** `MAN-NNNN` (`POST /api/assr/creditors/create`)
  use the same counter floored at the live numeric max (`nextServicePONumber`,
  `nextManualCreditorCode`, `services/assrNumbers.ts`). Generating a PO only fills an EMPTY `po_no`; a
  second press gets 409 with the number already stored.
- **Reopen for a DIFFERENT complaint** (`POST /api/assr/:id/reopen`,
  `service_cases.write`): a completed/voided case that comes back with a new
  problem keeps its number. The OLD `complaint_issue` is logged to the timeline
  as `case_reopened` BEFORE the field is overwritten with the new complaint; the
  case clears `closed_at` + `completion_date`, status → In Progress, and
  transitions to the chosen assessment stage (`under_verification` /
  `pending_solution` / `pending_review`, `REOPEN_STAGES`). Prior supplier returns
  stay as history. Distinct from "+ Add Supplier Return" (same complaint, another
  factory trip); the Reopen button (`ReopenCaseControl` / `MobileReopenControl`)
  shows only on a closed case.

## Gotchas

- The case Timeline (desktop and phone) shows only the key actions listed in
  `vendor/scm/lib/assr/timeline.ts`; any other `assr_activity.action` is hidden
  behind "Show all updates". Add a new progress action to that list.
- `voided` needs a real label everywhere (`assr-stage-labels.ts`) — pipeline
  ORDER and stage WORDS are two separate tables; a surface that invents its
  own word for a non-step value is how the raw slug `voided` leaked onto the
  customer portal stepper before.
- The stage counter and the "change to" dropdown must both read the SAME
  filtered stage list — one reading the unfiltered table produced "Step 2/5"
  next to a 7-item list.
- The server's sub-status allowlist must match the frontend's set exactly —
  a missing `pending_customer_pickup` once meant a case could enter that leg
  but never be switched back (400).
- Surface `useSoSearch`/similar errors to the user; do not let a fetch error
  render as an honest "no results" — the SO-picker gate silently 403ing once
  looked identical to a genuinely empty search.
- Reuse ONE predicate string across list / aggregate / detail / print readers
  (ask the DB with it, don't restate it in TypeScript) — a rule enforced on
  only one of two routes serving the same content (JSON detail vs. print) is
  not enforced.
- The frontend `PageGuard` gate (`org.sales.staff`) is currently **narrower**
  than the backend's company-grant gate — a HOUZS grantee without a Sales
  title needs an explicit page grant even though the API would answer them.
  Known and deliberate; do not "fix" by loosening the backend instead.
- Desktop and mobile must change together (one shared file each) for: the
  stage pipeline (`stages.ts`), the sub-status list, stage labels, intake
  required fields (server guard is the source), enum option lists, the
  note-audience wording, the Order PO reader, `PATCH_FIELDS`, product
  category, the own-team leg markers (`inspection_by` / `pickup_by` /
  `delivery_by`) that gate the delivery-sheet sync, the Supplier Returns list
  (`components/assr/SupplierReturnsList.tsx` desktop, `MobileFactoryTrips` in
  `MobileServiceCase.tsx` mobile — shared logic in `assr/returns.ts`), the
  Reopen control (`ReopenCaseControl` desktop / `MobileReopenControl` mobile —
  same stage options + closed-case gate), survey-email fallback, SO typeahead,
  attachment upload, access
  gating, and the "a Sales rep may not edit" redirect
  (`auth/salesAccess.isSalesNonDirector`). Hand-copying any of these is what
  drifted before.

## Where the code is

- `frontend/src/pages/ServiceCases.tsx`, `frontend/src/pages/MyCases.tsx` —
  desktop list/detail/"my cases".
- `frontend/src/mobile/MobileServiceCase.tsx`,
  `frontend/src/mobile/MobileMyCaseDetail.tsx` — mobile (editable / read-only
  for a non-director Sales rep).
- `frontend/src/vendor/scm/lib/assr/stages.ts` — pipeline order (no words).
- `backend/src/scm/shared/assr-stage-labels.ts` +
  `frontend/src/vendor/scm/lib/assr-stage-labels.ts` — stage WORDS
  (byte-identical pair).
- `frontend/src/vendor/scm/lib/assr-sub-statuses.ts` +
  `backend/src/scm/shared/assr-sub-statuses.ts` — sub-status list.
- `backend/src/routes/assr.ts` — the ~50-endpoint router.
- `backend/src/services/assr.ts` — create/list/transition logic.
- `backend/src/services/assrVisibility.ts` — company + row visibility.
- `backend/src/services/assrStages.ts`, `assrSla.ts`, `assrEscalation.ts`,
  `assrOrderPos.ts` — open-stage predicate, SLA targets, escalation sweep,
  Order PO merge.
- `backend/src/routes/assr_print.ts` — the printable route.
- `backend/src/routes/assrFormIntake.ts`, `deliverySheetSync.ts`,
  `backend/src/lib/intake-company.ts` — pre-auth sheet/intake integrations.
- Issue Category names WHO caused the problem (owner 2026-12-12), 14 names in Service Maintenance; the fallback list is `ASSR_ISSUE_CATEGORIES` in `frontend/src/vendor/scm/lib/assr/case-fields.ts`. Wrong spec with the right SKU is decided by comparing SO, PO and goods, not filed as Incorrect Item.
