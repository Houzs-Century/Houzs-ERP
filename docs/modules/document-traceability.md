# Document traceability (cross-document display)

Read-time, display-only surfacing of "which Sales-side documents did this
purchase document's items end up assigned to" (and the reverse) on PO / GRN /
PI / DO / SI list drill-downs and the Relationship Map. No DB writes, no
snapshot — every linkage is resolved fresh from data that already exists.
Used by SCM/procurement/sales staff reading any of those document lists.

## Statuses and flow

No document status of its own — this module reads other documents' data. Its
lifecycle rule: a company-1 bound line converted to a live PO is hard-bound
to that PO (`docs/modules/mrp.md`); every other line floats until DO. Three distinct
linkages answer different questions and are not interchangeable:

| # | Linkage | What it is | Survives delivery? |
|---|---|---|---|
| A | **Floating MRP coverage** (`computeMrp`) | which outstanding PO currently covers which SO line, pooled/greedy by delivery date | No — computed only over outstanding demand, evaporates once a line ships |
| B | **Stored raise-link** (`purchase_order_items.so_item_id`, provenance notes, mig-0235 allocation slices) | the SO line a PO line was raised FOR | Yes, but nullable/unenforced — not immutable, has been rewritten by repair scripts |
| C | **Physical batch/lot trail** (`batch_no` = source PO, via GRN/FIFO) | which PO a SHIPPED line's goods physically came from | Yes, but best-effort — only for batched stock |

**Before a Delivery Order exists**, a pooled line is matched only by the
floating MRP allocator (A); a company-1 bound line on a live PO is bound to
that PO (B is its binding, `lib/hard-bound-batch-binding.ts`). **At DO creation**,
`resolveShipCommitments` decides binding (sofa detection, stored SO-line
batch, the stored raise-link, live shortage) and stamps
`committed_po_batch_no` on the DO line — the MRP allocator is NOT consulted at
this step. From that moment the DO line, OUT movements, lot consumptions and
COGS are **anchored history and never recomputed**.

PO "Assigned SO" resolves by precedence per SKU: **(a) delivered DO-lock (C)**
> **(b) stored origin (B)** > **(c) MRP floating (A)** > dash. A **pooled**
company (every company but `HARD_BOUND_COMPANY_ID`, i.e. 2990) resolves
**(a) > (c) > (b)** instead: when the pooled walk gives
a PO to an earlier-delivery SO, the PO names that SO and the raised-for SO
shows as the "Bought for" chip; (b) still answers when MRP has nothing for the
SKU (received / stock). A
`storedLink`/provenance slot is shown ALONGSIDE the precedence winner (not
replacing it) whenever it differs. Sales docs (DO, SI) show **Source PO**
(linkage C, physical); purchase docs (PO, GRN, PI) show **Assigned SO**
(precedence above) plus **Delivered** (the DOs that shipped from this PO).

## Permissions

No dedicated permission — `GET /po-so-coverage/:type/:id` and
`/document-flow/:type/:id` ride the same coarse SCM read gate (same
sensitivity class: SO doc-no + delivery date only, **no cost, no margin**).
Opening a linked document from a chip is gated by that document's own normal
permission (e.g. `scm.procurement.po`).

## Rules that must not break

- **A ≠ B.** A PO's stored raise-link (B) and its current pooled MRP cover
  (A) can name different SO lines — never present them as one "assigned SO".
- The stored link (B) binds before a DO only for a company-1 bound line on a
  live (non-DRAFT, non-CANCELLED) PO; for a pooled line it stays provenance.
- A header/list chip set must be derived **only** as the union of that
  document's own lines' per-line resolver output — never a second,
  independent rollup (a second rollup produced phantom chips from
  re-pointed/orphaned ledger buckets).
- Never label a provenance or floating chip "Locked". Three identities only:
  **anchored** (solid, delivered/execution fact), **provenance** (muted,
  "Bought for `<SO>` — procurement provenance, not the live assignment"),
  **floating** (dashed + trailing "~", "recomputed on every view"). A
  `locked:true` payload with no `source` field (older/cached) must degrade to
  provenance, never anchored.
- All resolvers are company-scoped; do not read across companies.
- Relationship Map purchase side for pooled stock: the lots a DO drew, walked back
  through stock transfers (`lib/doc-flow-stock-paths.ts`), add the origin PO / GRN /
  PI and a `stockPaths` list (PO -> GRN -> ST -> DO, SA, PC Receive). An order's own
  linked PO stays; a lot with no source reads "Opening stock / no source document".
  From a PO / GRN the same walk runs forward and links the PO to those DOs. Only a
  provenance edge draws the SO -> PO line as "bought for".
- Full map (one layered graph, desktop canvas and phone list from one layout,
  `flow-graph-layout.ts`): every link points right; more than 6 documents of one
  type in one column fold into a group, except the anchor and up to 12 documents on
  its own path; ST and SA are nodes and anchors, each lot hop is a dashed 'lot'
  link; every node shows status, date and total quantity. Opened by
  `RelationshipMapButton` or "Open full map" in the 7-slot dialog. A link that
  skips a column runs in a lane above its row (`edgePath`); a 5-column chain fits
  the 1440 px window. A document beside the chain (loaner CN) is `aside` in the
  7-slot dialog and never takes a slot.
- One look per document type: the 7-slot dialog, the full map and the phone map
  take card colours from `flowCardTone` (`lib/flow-card-tone.ts`) and the status /
  date / qty line from `nodeFacts`; a chain hop between two existing documents is
  Full Transfer blue, a hop to a slot not created yet is grey dashed.
- Do **not** touch DO status derivation or delivery-planning state from this
  module — it only reads `delivery_orders`/`delivery_order_items`/inventory
  ledgers, never writes, and status logic is owned elsewhere.
- Doc-number prefixes (`2990-` vs bare) are DATA, copied verbatim
  (`batch_no` = `po_number`) — never strip/normalize on display; the two
  namespaces can hold the same tail, so a normalized display could name the
  wrong document.
- A migration may never rewrite a downstream row's `item_code` (or any
  attribute) without predicating on the OLD value it claims to migrate from —
  blind restamping can make a wrong link agree with a wrong code and erase
  the finding (`migration-copy-never-compute`).
- FOC (free line) is decided by exactly one function, `isFocLine` — do not
  re-derive per surface; before it existed, the same line read FOC on the
  delivery order and Sale on the invoice.
- `computeMrp` runs **at most once per request** on any list endpoint —
  reverse-coverage and delivered/source-PO resolvers must not call it again
  or call it per-SKU in a loop.
- A drill-down cell fed by a second/async query renders **WORKING…** while
  loading and **NOT LOADED** on failure — never `STOCK` or a bare dash, which
  are answers, not loading states.

## Gotchas

- A stored-link-vs-delivered divergence is expected, not a bug; a **double
  SERVE** in the delivered ledger (two DOs claiming the same shipped unit) is
  the actual defect to chase.
- Mixed doc-number prefixes across companies are almost always an **import
  reference defect** (a note/`batch_no` naming a pre-import doc number), not a
  minting gap — fix via the proven three-part repair rule (resolves inside
  one company only), never a blanket rename; renaming a live `batch_no`
  corrupts the costing trail.
- LIST cells cap at ~4 chips + a `+N` toggle; drill-down/detail rows always
  render every chip — do not apply the list collapse rule to detail rows.
- On the SO list "PO No." cell, solid chip = goods source (execution), muted
  chip = raised PO shown only when it differs from the source — do not
  collapse these into one bucket.
- Only the DO relationship map renders the 7-node (two-chain) shape; SI and
  DR intentionally keep 5 nodes (Payments / the Return itself have no 7-node
  slot). A 6-node array silently drops the 6th node — define a new canvas
  position before adding one.
- A PO's GRN nodes — and the PO-list "GRN No" column and its `has_children`
  lock — are the union of the PO's own lines' `grn_items` links and the header
  FK, never the header FK alone: a supplier multi-receive (grns
  `/from-po-items`) heads ONE GRN at the first source PO while its lines span
  many, so a header-only rollup hid that receipt on every OTHER source PO (it
  read "received with no GRN"). The PO export keeps the header FK only, on
  purpose — the per-line reads would blow the Worker subrequest budget over
  every PO a tab matches.
- A GRN's PI and Purchase Return nodes are found the same way: line link
  (`grn_item_id`) union header `grn_id`. A return raised from the PO page has
  no header GRN, so a header-only read hides it.
- Customer reference display has one resolver per kind: a Sales Order uses
  `salesOrderRefOf` (`customer_so_no || ref`, the edited Ref No. first); a DO /
  SI / DR uses `customerRefOf` (`ref ||
  customer_so_no || po_doc_no`) via `CustomerRefHeader` — a locally-typed
  header missing `ref` silently degrades to the wrong fallback and
  TypeScript's excess-property check will not catch it inside a `useMemo`.

## Where the code is

- `backend/src/scm/routes/po-so-coverage.ts` — precedence resolver (a/b/c).
- `backend/src/scm/routes/document-flow.ts` — the stored relationship graph.
- `backend/src/scm/lib/doc-flow-stock-paths.ts` — lot source chains on the map.
- `backend/src/scm/lib/doc-flow-node-facts.ts` — node date and quantity; `frontend/src/vendor/scm/lib/flow-graph-layout.ts` + `components/FlowGraph.tsx` — the full map.
- `backend/src/scm/lib/source-po-trace.ts` — the shared consumption→lot→batch
  trace (linkage C), forward and reverse.
- `backend/src/scm/routes/mrp.ts` — `computeMrp` / `mrpReverseCoverage`
  (linkage A).
- `frontend/src/components/DocumentLinesExpansion.tsx` — desktop drill-down
  chips, chip-identity helpers.
- `frontend/src/mobile/MobileModuleDetail.tsx`,
  `frontend/src/mobile/source-chips.tsx` — mobile chip parity.
- `frontend/src/mobile/MobileRelationshipMap.tsx`,
  `frontend/src/mobile/relationship-map-model.ts` — mobile Relationship Map.
- `frontend/src/components/scm-v2/DocumentRelationshipMapModal.tsx`,
  `frontend/src/pages/scm-v2/so-relationship-map.ts`,
  `frontend/src/pages/scm-v2/sales-doc-relationship-map.ts` — desktop maps.
- `frontend/src/components/SoSourceChips.tsx` — SO-side source/ready chips.
- `frontend/src/lib/customer-ref.ts` — the one customer-reference resolver.
- `frontend/src/vendor/scm/lib/foc-line.ts` — the one FOC-line rule.
