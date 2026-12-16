import type { SupabaseClient } from '@supabase/supabase-js';
import { scopeToCompanyId } from './companyScope';

/** A supplier binding already filed under the NEW code for a supplier that the
 *  SKU being renamed is also bound to. The rename would give that supplier two
 *  bindings for one item, which `supplier_material_bindings_one_per_item_uq`
 *  refuses (ticket HC-0298). */
export interface RenameBindingConflict {
  supplierId: string;
  supplierName: string;
  bindingId: string;
  itemCode: string;
}

export type RenameConflictCheck =
  | { ok: true; conflicts: RenameBindingConflict[] }
  | { ok: false; message: string };

/** Bindings under `newCode` whose (supplier, kind) also has one under `oldCode`,
 *  in the active company only. A failed read is returned, never treated as "none". */
export async function findRenameBindingConflicts(
  supabase: SupabaseClient,
  companyId: number,
  oldCode: string,
  newCode: string,
): Promise<RenameConflictCheck> {
  const bindings = () => supabase.from('supplier_material_bindings');
  const { data: oldRows, error: oldErr } = await scopeToCompanyId(
    bindings().select('supplier_id').eq('item_code', oldCode).eq('material_kind', 'mfg_product'),
    companyId,
  );
  if (oldErr) return { ok: false, message: oldErr.message };
  const supplierIds = [...new Set((oldRows ?? []).map((r) => String(r.supplier_id)))];
  if (supplierIds.length === 0) return { ok: true, conflicts: [] };

  const { data: newRows, error: newErr } = await scopeToCompanyId(
    bindings().select('id, supplier_id, item_code')
      .eq('item_code', newCode).eq('material_kind', 'mfg_product').in('supplier_id', supplierIds),
    companyId,
  );
  if (newErr) return { ok: false, message: newErr.message };
  if (!newRows || newRows.length === 0) return { ok: true, conflicts: [] };

  const ids = [...new Set(newRows.map((r) => String(r.supplier_id)))];
  const { data: sups, error: supErr } = await scopeToCompanyId(
    supabase.from('suppliers').select('id, name, code').in('id', ids),
    companyId,
  );
  if (supErr) return { ok: false, message: supErr.message };
  const nameOf = new Map((sups ?? []).map((s) => [String(s.id), String(s.name ?? s.code ?? s.id)]));
  return {
    ok: true,
    conflicts: newRows.map((r) => ({
      supplierId: String(r.supplier_id),
      supplierName: nameOf.get(String(r.supplier_id)) ?? 'a supplier',
      bindingId: String(r.id),
      itemCode: String(r.item_code),
    })),
  };
}

/** Plain-English refusal for the SKU master's save message. */
export function renameConflictReason(newCode: string, conflicts: RenameBindingConflict[]): string {
  const names = [...new Set(conflicts.map((c) => c.supplierName))].join(', ');
  return `"${newCode}" already has its own supplier price under ${names}, and this SKU has one too. `
    + 'Delete or merge the one under the new code on the supplier\'s SKU Pricing tab, then rename.';
}

const TABLE_LABEL: Record<string, string> = {
  supplier_material_bindings: 'supplier price',
  warehouse_rack_items: 'rack stock',
  inventory_lots: 'stock lot',
  product_dept_configs: 'department setting',
  hr_item_kpi: 'KPI setting',
  supplier_scan_codes: 'scan code',
};

/** Reason for a unique clash met mid-cascade (any table without a precheck). */
export function renameTakenReason(newCode: string, table: string): string {
  const what = TABLE_LABEL[table] ?? table.replace(/_/g, ' ').replace(/ items$/, ' line');
  return `"${newCode}" already has its own ${what} record, so the rename stopped there. `
    + 'The SKU still has its old code. Ask IT to merge the two records, then rename.';
}
