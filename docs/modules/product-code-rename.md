# Module: Product code rename (SKU Master)

Per-module technical doc for changing a SKU's code — what the one request does,
which tables follow the new code, which deliberately keep the old one, and the
test that stops the two lists going stale.

> **Written 2026-09-15**, for the owner's question 「如果我要换 product code
> 应该怎么样呢」. Everything below was read out of the tree and production's
> catalog on that date (read-only runs 34965615433 and 34970682915).
>
> **Line numbers are deliberately absent.** Resolve a route with
> `npm --prefix backend run gen:route-locator`, then grep
> `docs/generated/route-locator.md`.

---

## 1. How staff do it

Products -> SKU Master, edit the code on the row, save. That sends
`PATCH /api/scm/mfg-products/:id` with `{ code }` (gate: `scmAreaGuard("scm.procurement.products")`,
see `docs/generated/route-capability-matrix.csv`). The response carries
`renamed: { "<table>.<column>": <rows re-pointed> }` for every column it touched.

## 2. What the request does, in order

`patchMfgProductHandler` in `backend/src/scm/routes/mfg-products.ts`:

1. Loads the SKU **in the active company only**; a SKU of another company is 404.
2. Asks whether another SKU of the same company already has the new code. A
   failed read REFUSES (409 `duplicate_check_failed`); a taken code is 409
   `duplicate_code` carrying `existingSku: { id, code }`. Then, if a supplier the
   SKU is bound to already has a binding under the new code, 409
   `rename_binding_conflict` with `conflicts: [{ supplierId, supplierName, bindingId, itemCode }]`
   (one binding per supplier per item, HC-0298). The SKU master's save message
   links to that supplier's SKU Pricing tab. Nothing has been written yet. Other
   changes in the same save (name, prices) are then written under the old code.
3. For each column in `PRODUCT_CODE_CASCADE`
   (`backend/src/scm/lib/product-code-rename.ts`): `UPDATE ... SET col = new WHERE col = old AND company_id = active`,
   plus `material_kind = 'mfg_product'` on tables that also hold fabrics and raw
   materials. An error whose message says something "does not exist" is skipped
   (meant for a fresh database without the table; it would also skip a missing
   column, which is why the guard in section 5 checks every column exists on
   production). A unique clash aborts with 409 `rename_code_taken` (plain reason);
   any other error aborts with 500 `rename_cascade_failed`, both before
   `mfg_products.code` changes.
4. Updates `scm.mfg_products.code` last.

Two saves of one product (`backend/src/scm/lib/product-price-save.ts`): a save is
written only if the row is unchanged since it was read, else it is worked out again
on the newer row. A caller sends `was`, the prices it showed before typing; only
prices that differ from `was` change. If somebody else changed the same price
meanwhile: 409 `price_changed`, with `clashes` and the price there now. Without
`was`, a seat price missing from the list is kept, but an old value in it is written.

Not transactional (supabase-js), but retryable: the SKU keeps its old code until
step 4, and a retry finds already-renamed rows matching nothing.

There is no foreign key to `scm.mfg_products.code` and no trigger on it
(run 34965615433) — step 3 is the only thing that moves the code.

## 3. Columns that FOLLOW the new code

All in schema `scm`, all carrying `company_id`.

| group | columns |
| --- | --- |
| Sales documents | `mfg_sales_order_items.item_code`, `mfg_so_price_overrides.item_code`, `delivery_order_items.item_code`, `sales_invoice_items.item_code`, `delivery_return_items.item_code` |
| Purchase documents (`material_kind` scoped) | `purchase_order_items`, `grn_items`, `purchase_invoice_items`, `purchase_return_items` (`item_code`) |
| Consignment | `consignment_sales_order_items`, `consignment_delivery_order_items`, `consignment_delivery_return_items`; `purchase_consignment_order_items`, `purchase_consignment_receive_items`, `purchase_consignment_return_items` (these three `material_kind` scoped) |
| Amendments | `so_amendment_lines.new_item_code`, `po_amendment_lines.new_item_code` — a pending amendment applies this code onto the line later |
| Product requests | `product_request_lines.item_code` — the SKU each Purchase Consignment Order line is raised with; the order door refuses a code the catalogue no longer has. Snapshot line added by hand from the migration; the first re-probe after deploy confirms it |
| Stock | `inventory_movements`, `inventory_lots`, `inventory_lot_consumptions`, `stock_transfer_lines`, `stock_take_lines`, `warehouse_rack_items`, `warehouse_rack_movements` (`item_code`) |
| Masters and prices | `supplier_material_bindings.item_code` (`material_kind` scoped), `master_price_history.item_code`, `mfg_product_price_history.item_code` (dated selling price), `product_dept_configs.item_code`, `hr_item_kpi.ref`, `pwp_codes.trigger_item_code`, `pwp_codes.redeemed_item_code`, `addons.service_sku` (a service add-on's SVC-* SKU), `supplier_scan_codes.item_code` (a supplier's printed code taught on the delivery-order scan card; snapshot line added by hand from the migration) |

Ten of these were added 2026-09-15 — the two amendment columns, the six
consignment tables, `mfg_product_price_history` and `addons.service_sku`:
`docs/bugs/0939-renaming-a-sku-code-left-pending-amendments-consignment-line.md`.

## 4. Columns that KEEP the old code, and why

`PRODUCT_CODE_KEEPS_VALUE` in the same file carries the reason per column. In short:

- `scm.mfg_so_item_deletions.item_code` — forensic record of a deleted line as it was.
- AutoCount's own codes: `scm.supplier_material_bindings.ac_item_code`,
  `public.assr_cases.item_code`, `public.assr_items.item_code`,
  `public.purchase_orders.item_code` (AutoCount outstanding-PO snapshot),
  `public.stock_items.item_code` (AutoCount StockItem cache). AutoCount does not
  rename when the ERP does.
- The supplier's model code: every `supplier_sku`.
- Other entities' own keys: `scm.product_models.model_code`, `scm.products.sku` /
  `model_code` (POS retail catalogue), `scm.purchase_order_lines.sku`.
- Typed text in legacy modules: `public.sales_entry_items.item_code`,
  `public.project_defects.item_code`.
- 3 columns on pre-SCM tables left in `public` (`mfg_purchase_order_items`, `mfg_purchase_order_lines`): no reader,
  0 rows on 2026-09-15.

Also not touched: JSON inside `variants`, `pwp_rules.trigger_size_codes` /
`reward_size_codes` (size codes, not SKU codes), and text that merely mentions a
code (Description 2, remarks). Printed documents that were already issued keep
what they printed.

## 5. The guard

`backend/tests/productCodeRenameCoverage.test.ts` fails when:

- a column in `backend/tests/fixtures/product-code-columns.snapshot.json`
  (production's text columns named `*item_code` / `*product_code` /
  `*material_code` / `*sku` / `*model_code`, plus `hr_item_kpi.ref`) is in
  neither list;
- a migration in `backend/src/db/migrations-pg/` sorting after the snapshot's
  `newestMigrationAtCapture` creates, adds or renames to such a column and it is
  in neither list;
- a kept column no longer exists on production, or a column is in both lists;
- a cascaded column is missing on production, has no `company_id`, or sits on a
  table with `material_kind` without the `kind` scope.

Refresh the snapshot: on a branch, point a manual read-only workflow step at
`node scripts/probe-product-code-columns.mjs` with `DATABASE_URL` (the 2026-09-15
capture ran it as a temporary step of `probe-category-constraints.yml`, run
34970682915, removed before merge), upload the file it writes on the runner,
`backend/product-code-columns.snapshot.json` [external], as an artifact, and copy
it over the fixture. The run log also prints each column's row count and how many
rows hold a live SKU code, which is the evidence for deciding a new column.

`backend/tests/destructiveGuardsRefuseUnreadableProbe.test.ts` drives the real
handler: the duplicate probe refusals, and a rename that flips the added columns
while `supplier_sku`, `ac_item_code`, the delete audit, a fabric row and another
company's line stay.

## 5a. Sofa compartment code rename (Maintenance)

Editing a code in place in Maintenance -> Sofa Compartments (master scope) calls
`POST /api/scm/maintenance-config/sofa-compartments/rename` `{ from, to, apply }`
(gate: `canWriteScmConfig` + resolved active company), backed by
`scm.rename_sofa_compartment(company_id, from, to, apply)`.

- Active company only. `apply` must be `true` to write; anything else is a preview.
  The screen always previews, shows the counts, then confirms.
- Refused (409 `in_use`, with counts) while ANY SKU, doc line, stock row, price
  override, binding, PWP code, legacy per-model compartment, POS combo or personal
  quick pick of the company uses the code: it is the suffix of every SKU code
  (`<MODEL>-<code>`). Owner 2026-10-02: only an unused code (a typo) is renamed; the
  wording staff see changes through the SKU name or the compartment description.
- Rewrites only exact JSON values: the company's compartment pools (every scope)
  and its meta entry, Model `allowed_options.compartments`, combos, quick picks. An
  uploaded photo is filed under the old code and is dropped (re-upload).
- The new code has no spaces (the sofa canvas cannot parse one) and keeps
  `<longest SOFA model code>-<code>` within 30 characters.

## 5a-2. Model code change (Modular)

`PATCH /api/scm/product-models/:id` with a new `modelCode` calls `scm.rename_model_code(company_id, model_id, new_code)`:
the model, its SKUs' `mfg_products.base_model` and the company's `sofa_combo_pricing`, `sofa_quick_picks` and
`personal_quick_picks` rows move in one transaction. SKU item codes (`<MODEL>-<comp>`) do not change.
- 409 `code_taken` (another model, SKU, combo or quick pick already uses the new code), `code_shared` (another model still
  holds the old code), `pos_combos_in_use` (2990 POS combos are append-only; retire them on the POS first).
- A model name change needs none of this: SKU Master reads the live name through `model_id`.

## 5a. Merge models (many Product Models into one)

Modular -> "Merge models": pick the kept Model, add the others, Check, then Merge. Same gate.
`POST /api/scm/mfg-products/merge/models/plan|apply` runs the planner and writer of
`backend/scripts/merge-duplicate-models.mjs` (`scripts/lib/duplicate-model-merge-plan.mjs`, `-run.mjs`).
Each ACTIVE SKU moves under the kept Model; two codes of one size go through the code merge below.
A folded Model's INACTIVE SKUs move under the kept Model too (`inactiveMoves`: model_id + base_model),
so a folded Model ends with no SKU and switched off; the kept Model's own INACTIVE SKUs stay.
A kept Model that was off switches on.
Refused whole: Models whose ACTIVE SKUs are bound to more than one main supplier, of any size (owner
2026-11-10: Models of different suppliers are never merged; a SKU with no main supplier does not count),
a folded Model whose INACTIVE (merged-away) codes carry a main supplier the kept Model does not have
(`different supplier: ...`, because the fold moves them), a SKU with no size, a folded Model with sofa
rows. Only a script book group marked `ruledOneProduct` passes the supplier rules; the Modular screen,
the SKU-merge fold and the orphan repair never can.

**Modular list** (`GET /api/scm/product-models`) returns `sku_count` and `active_sku_count`. The page
hides a Model whose codes are all off (a merge leftover) unless "Show inactive" is ticked
(`?showInactive=1`); a switched-on Model with no code yet stays visible (the "0 SKUs" orphan flag).
The count reads "2 of 5 on" when some codes are off (`frontend/src/pages/scm-v2/products/modelVisibility.tsx`).

## 5b. Merge codes (many into one)

SKU Master -> "Merge codes": pick the kept code, add the old codes one by one,
Check, then Merge. Gate `scm.products.merge`. `POST /api/scm/mfg-products/merge/plan|apply`
(`backend/src/scm/routes/mfg-product-merge.ts`) runs the same planner and writer
as `backend/scripts/merge-duplicate-skus.mjs` (`scripts/lib/duplicate-sku-merge-plan.mjs`, `-run.mjs`).

- Moves every column in section 3 off each old code, then sets the old row INACTIVE.
  Catalogue-side rows (`STAYS_ON_DROP`: bindings, price and cost history) stay on the old code.
- Cost: lots are re-keyed, each keeping its own date and unit cost. Nothing is re-costed.
- Refused per old code: ledger qty differs from open lots (repair with a scoped retro-cost first),
  negative stock, an open stock take that counts both codes, different category, kept code not ACTIVE.
- Apply sends back the plan's confirm phrase; a world that changed since Check is refused (409).
- Each old code commits in its own transaction together with its undo list in `audit_events`
  (action `scm.sku.merge`).
- After a merge, SO stock allocation is queued for recompute (docs/bugs/0675).
- **The emptied Model folds (owner 2026-11-10, option C, automatic).** After the codes commit, a dropped
  code's Model that now has no ACTIVE code and differs from the kept code's Model is folded into the
  kept code's Model in the same request, with the Model merge's writer and an `scm.model.merge` audit
  row (`backend/src/scm/lib/sku-merge-model-fold.ts`). Only a pure fold runs: the planner's refusals
  apply, and a fold that would also merge, move or fill an ACTIVE code, or a kept Model that is off,
  is refused. A refused or failed fold never undoes the SKU merge; `/apply` returns `modelFolds`
  (`fold`, `codes`, `reason`) and the dialog prints "Model X was not merged: <reason>". `/plan`
  returns the same `modelFolds` as a preview, planning the merged codes as already off.
- **Leftovers from before 2026-11-10:** `backend/scripts/merge-orphan-models.mjs` (Actions: "Merge
  orphan Product Models", plan by default) folds each Model with no ACTIVE code into the one Model its
  merged codes went to, read from `scm.sku.merge` audit rows and the two `data/duplicate-*-merges.json`
  rulings; a Model with no record, or two targets, is listed and left alone.
- AutoCount is not merged: staff merge the listed AutoCount items by hand (Change Item Code,
  "Perform Merge"). The ERP holds no live AutoCount item list to check against.

## 6. Open

- **UNKNOWN:** whether documents carrying a renamed SKU still post to AutoCount
  without an AutoCount item of the new code. The ERP does not rename AutoCount's
  item; this was not measured.
