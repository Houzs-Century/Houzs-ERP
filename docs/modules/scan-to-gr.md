# Scan → Goods Receipt (delivery-order OCR)

Photo/scan a supplier **delivery order** → a background job reads it and creates
a **DRAFT Goods Receipt** by **converting the matching open PO line(s)**. The GR
twin of `scan-to-so.md`; read that first for the shared pipeline. This guide
lists only what differs for GR.

## Safety invariants (do not weaken)

- A scan **only ever lands a DRAFT / unposted GRN.** Stock posts later, on the
  operator's DRAFT→POSTED (`PATCH /grns/:id/post`). No OCR read moves stock.
  The core sets `status: 'DRAFT'` **explicitly**: the live `scm.grns.status`
  default is `'POSTED'`. Until 2026-10-01 it relied on that default, so every
  scanned GRN read "Submitted · inventory received" with no IN written and no PO
  rollup, and Cancel was refused as `grn_consumed_downstream` (nothing on hand to
  reverse). `tests/grnFromPoItemsCore.test.ts` fakes the live default to keep it so.
- **Convert, never standalone.** The GRN is created from PO line(s) via
  `createDraftGrnFromPoItems` (`lib/grn-from-po-core.ts`), so PO outstanding
  clears. A standalone GRN is never fabricated.
- **Never a wrong link.** If the matcher cannot confidently resolve the PO
  line(s), **nothing is created** — the job lands *needs-review* (status `done`,
  `linked_doc_no` null, slip retained, a plain note) and the operator receives
  from the PO by hand. The note lists each scanned line and why, including a
  refused PO's live status ("HC-PO-2609-223 is marked Received"), on hold, another
  supplier's PO ("HC-PO-010086 is OHANA STUDIO's PO"), or no open line found (`printedPoWhy`),
  for a row's PO and the header's alike. Our number with the location inside
  ("HC-SRW-PO-2610-091") resolves when that PO ships to that warehouse.
- **Known PO, unknown codes.** A row whose PO is known but whose code matches
  nothing (DIGLANT prints its own `T1MAMWA0MK`) is matched by product name
  (`nameMatchItem`: every word only that item has on the PO must be printed; item-group words such as MATT / MATTRESS are not needed, and a hyphen suffix counts, so FLEXICARE-C is not FLEXICARE-S);
  the note says how many rows matched by name. Before the name, a row printing one of our SO numbers is a SET (Dorsettloft: "DSL8030 - 2 + L" x1 = two PO pieces): it takes every piece raised for that SO (`setLinesBySo`, narrowed by a printed model number against our code or the supplier's), at the remaining qty; with a known supplier the SO alone anchors it, since their header P.O. is often their own "S/O 1878". A row no name matches is
  "not on the PO" (free gifts). When no row lines up at all, the draft carries
  every line still owed on the named PO(s) (`poFallback`) only when the
  delivery order's qty equals what each owes; otherwise needs-review with the
  counts (`qtyMismatch`). Never with an unresolved supplier.

## Desktop: scan, check, then create (`/scan-gr/check/*`, `routes/scan-gr-check.ts`)

The desktop modal no longer drafts straight from the scan. `POST /check/upload` takes any
number of files; a PDF of several pages is split into its documents (`lib/scan-split.ts`:
a Haiku call says where each starts, `planChunks` keeps the file whole unless the answer
covers every page once, in order; adjacent chunks with the same `docNo` stay one document).
A failed read call fails the row (`NOTE_READ_FAILED`, Read again), never an empty read; an answer cut
at max_tokens keeps its lines and a multi-page PDF is re-read page by page into one read
(`lib/grn-scan-pages.ts`, header from page 1); a kept read with no lines is never reused. Each document is a `scan_jobs` row with `batch_id` and
`review_state` `reading -> pending -> created | discarded`; the runner keeps the read +
match as `review` (`lib/grn-scan-check.ts` `buildReview`) instead of drafting. `GET /pending`
returns the caller's own `reading`/`pending` rows (14 days) with suppliers, open PO lines,
`duplicateOf` (a non-cancelled GRN of the same supplier with that `delivery_note_ref`, spacing and
case aside), `repeatOf` (the same D.O. earlier in the waiting list) and `blocked`. `PATCH /:id` saves an edit; `POST /create {ids}` converts each through
`createDraftGrnFromPoItems` (DRAFT only, company-scoped PO-line read, qty capped);
`POST /discard {ids}` hides rows. A repeat starts unticked; the operator may still create it.
Rows the matcher left untied are tied by name for the operator to check (`suggestByName`,
"Matched by name"): every word of our item code printed, MATT aside, on a PO this delivery order is
known to be for (printed, or the PO of its other rows), or one open line of the supplier; never a
guess among POs. Racks written beside any row carry onto the card and the draft line
(`applyScanRacks`). On Create, each printed code on a tied row is saved in `supplier_scan_codes`, so
the next delivery order matches it. `REVIEW_VERSION`: older copies are rebuilt from the stored read.

**Free gifts** (a row on no PO, e.g. DIGLANT's pillows): a row picks PO and SKU from dropdowns; the SKU list
is what is owed on the chosen PO, else everything owed plus the supplier's other SKUs
(`GET /check/supplier-skus`), which can only be free gifts. Create adds it to the
first draft with no PO link at RM0, zero-cost acknowledged, under the product's own item group
(`lib/grn-scan-gifts.ts`), so it never reaches AutoCount, and remembers the printed code in `scm.supplier_scan_codes`: the next delivery
order arrives with that row already marked. A document needs at least one PO line to be created.
Mobile (`MobileGrnScan`) still uses `/enqueue` (photos of one delivery order = one draft).
The scanned file(s) are copied into the Files of every receipt the scan creates, desktop and mobile
(`lib/scan-attach.ts`); when that fails the receipt stands and the operator is told to attach by hand.

## Endpoints (`/scan-gr/*`, gated `scm.procurement.grn`, writeLevel `view`)

| Route | Purpose |
| --- | --- |
| `POST /scan-gr/enqueue` | multipart, repeated `file` (delivery-order pages). Stores photos to R2, inserts a `scan_jobs` row `document_type='GR'`, queues it, returns `202 {job_id}`. |
| `GET /scan-gr/jobs` | latest 20 GR jobs for the active company. |
| `GET /scan-gr/jobs/:id` | poll one job. |
| `GET /scan-gr/jobs/:id/codes` | printed codes on a finished scan that did not match by code (name-matched or not matched), one row per code, with the PO lines they could be (the named POs, else the supplier's open lines). |
| `POST /scan-gr/jobs/:id/codes` | `{pairs:[{printedCode, poItemId}]}`: only codes and lines that GET offered. Upserts `scm.supplier_scan_codes`; a job with no draft yet is matched again from its stored read (no OCR) and drafted. |
| `POST /scan-gr/jobs/clear-failed` | delete this company's terminal `error` GR rows. |
| `GET /scan-gr/slip-image?key=scan-slips/<id>` | serve the stored delivery-order photo (R2 proxy, `scan-slips/` prefix guard). |

## Pipeline (`routes/scan-gr.ts`)

`runGrnScanJob`: OCR → sample → match → convert.
1. `callClaudeGrExtract` (`lib/grn-scan-extract.ts`) — delivery-order prompt;
   extracts supplier, `poNo`, `doNo`, `deliveryDate`, and lines (item code /
   Article No / barcode, description, qty, and the row's own `poNo`). `qty` is
   SETS, never the piece total (Hookka prints `1 HB + 2 Divan` / Total Qty 3 for
   one set). No past delivery orders are sent as examples. Adding them raises the AI cost of
   every scan, and they must be the same supplier's, as staff corrected them: a sample is the AI's own read.
2. `insertGrnScanSample` writes `so_scan_samples` `document_type='GR'`.
3. `matchGrnScanToPoLines` (`lib/grn-scan-match.ts`, **pure**) over open PO lines
   + supplier bindings (`lib/grn-scan-load.ts`) + codes taught for the resolved
   supplier (`scm.supplier_scan_codes`, `lib/grn-scan-codes.ts`). Steps 3-4 live
   in `lib/grn-scan-draft.ts`, shared with the codes re-run. Identical lines of
   one item on one PO take a row's qty in PO line order.
4. Confident picks → `createDraftGrnFromPoItems` (one draft per ship-to warehouse) →
   stamp `scan_jobs.linked_doc_no` with the first GRN number; the job note names every draft. No picks → needs-review (no doc).
5. A rack the warehouse HANDWROTE beside a row ("R11-2", read as
   `lines[].rack`) is put on that row's draft line when it names exactly one rack
   of the GRN's warehouse ("Rack R11.2", `lib/grn-scan-racks.ts`). Placement
   only on a DRAFT; an unknown rack is left blank and listed in the note.
   After the L/R only digits follow, so look-alike letters read as digits
   ("L1b-2" -> L16.2).

**Queue routing:** the SO consumer (`processScanQueueMessage`) reads
`document_type` and delegates `'GR'` to `processGrnScanQueueMessage` (one-way
import, no cycle). The SO reaper is scoped `document_type='SO'`; GR has its own
`document_type='GR'` reaper on the GR poll endpoints, so the two never touch each
other's rows.

## Matcher (`lib/grn-scan-match.ts`) — how confidence is decided

Match order: **supplier, then PO number, then item code / barcode.**
- The printed supplier name resolves to ONE of our suppliers
  (`resolveScannedSupplier`: normalised name / code, else a unique containment
  match). When resolved, only that supplier's PO lines are candidates.
- The scanned `poNo` is normalised (uppercase, strip non-alnum) and resolved to
  our `po_number` (`HC-PO-…` / `2990-PO-…`) by `resolvePrintedPo`: exact, else a
  unique tail of 6+ digits, because suppliers print ours without the prefix
  (`PO-010080`, `PO: 2609-251`). A hit **scopes** matching to that PO. Their
  own refs (`S/O1791`) resolve to nothing and matching falls to item code.
- **A PO printed on the row** (a consolidated DO such as Hookka's, one of our
  POs per line, no header P.O.) anchors that row to that PO only. A printed row
  PO that is not one of our open POs (a fair/service ref like `ART-HOK-002`, a PO
  already received) leaves the row unmatched `po_not_open` — never item-matched
  onto another PO. When any row is anchored, a row that printed no PO is left
  `no_po_number` instead of item-matched.
- A scanned line resolves to our item code via: its own printed code (direct),
  or `supplier_material_bindings.supplier_sku` / `ac_item_code` → `item_code`, or
  a PO line's own `supplier_sku`. (Suppliers print `AMN-SF9050 SOFA 2B(RHF)`; we
  store `9050-2B(RHF)`.)
- A scanned line becomes a **pick only when it resolves to EXACTLY ONE open PO
  line.** Zero → `no_open_po_line`; many → `ambiguous`; both leave it unmatched
  (never guessed). Qty is clamped to the PO line's remaining.

**Confidence gate (no PO-number hit on the header or any row):** the scan is refused (needs-review, no
document) when the supplier is unresolved or when the picks span more than one PO.
When half or fewer of the scanned lines matched the one PO, the draft is still
created but flagged `weakMatch`: "Check the PO" goes on the GRN note, the scan
card and the notice. The draft never moves stock until someone posts it.

**Outcomes:** ≥1 pick → DRAFT GRN(s) linked to the source PO(s). Each unmatched
line is written by name, qty and reason (`describeUnmatchedScanLines`) onto the
GRN note and the scan card, so the operator knows what to add. 0 picks (or convert refused, e.g. an
over-receipt race) → needs-review, no document.

## Learning (`lib/grn-scan-review.ts`)

`noteGrnScanAccepted(svc, grnNumber)` fires from `grns.ts` `postGrnHandler` on
DRAFT→POSTED. It finds the GR `scan_jobs` row by `linked_doc_no`, then promotes
its `so_scan_samples` row `EXTRACTED → ACCEPTED` (it fills the star on the check screen; no later read uses it).
It **only ever marks ACCEPTED** — no rebuilt-correction blob like SO — because
the sample is the supplier delivery order (supplier codes), while the GRN lines
are our codes carried from the PO; there is nothing faithfully invertible, so
reading GRN lines back would manufacture a rule nobody wrote. Best-effort;
never blocks the post.

## Database

No new migration. Uses `document_type` + `linked_doc_no` on `scan_jobs` and
`document_type` on `so_scan_samples` (migration `20260919T1000`, slice 1). GR
jobs write `linked_doc_no` only (never `so_doc_no`).

## Frontend (desktop + mobile, one product)

- Desktop: `GoodsReceivedListV2.tsx` "Scan Delivery Order" secondary action →
  `ScanGrnModal` (`vendor/scm/components/ScanGrnModal.tsx`).
- Mobile: `MobileModuleList` scan icon (wired for `grns` in `MobileApp.tsx`) →
  `MobileGrnScan` (`mobile/MobileGrnScan.tsx`).
- Both: a finished card has "Match supplier codes" → `ScanCodesPanel`
  (`vendor/scm/components/ScanCodesPanel.tsx`), shared.
- Both reuse `vendor/scm/lib/scan-jobs.ts` (+ `linkedDocNo`, `linkedDocId`) and `authedFetch`.
  The job endpoints resolve `linkedDocId` (company-scoped), so the scan card's
  GRN number opens the draft directly.
- Correcting a scanned draft happens on the DRAFT, not on a pre-save review
  screen (it moves no stock): add from PO / add manual / delete / qty / racks on
  desktop; racks and add-manual on the phone. The phone shows a DRAFT's note as
  the amber notice.
