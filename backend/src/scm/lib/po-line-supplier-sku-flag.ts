import { readMfgProductBindings } from './supplier-bindings';
import { pgrestIn } from './pgrest-in-list';

const PRODUCT_KIND = 'mfg_product';

export type SupplierSkuFlag =
  | { kind: 'differs'; lineSku: string; linkedSku: string }
  | { kind: 'unlinked'; lineSku: string };

export type SupplierSkuFlagLine = {
  id: string;
  item_code: string | null;
  supplier_sku: string | null;
  material_kind: string | null;
};

const text = (v: unknown): string => String(v ?? '').trim();

/**
 * Why a PO line's supplier SKU disagrees with the supplier link of its item, or
 * `null` when it agrees. A line with no SKU is never flagged: the print falls
 * back to the linked one. Owner decision 2026-12-02 (HC-PO-2611-387): highlight
 * the mismatch, block nothing.
 */
export function supplierSkuFlag(lineSku: string | null, linkedSku: string | null): SupplierSkuFlag | null {
  const line = text(lineSku);
  const linked = text(linkedSku);
  if (!line) return null;
  if (!linked) return { kind: 'unlinked', lineSku: line };
  if (line === linked) return null;
  return { kind: 'differs', lineSku: line, linkedSku: linked };
}

/**
 * `line id -> flag` for every product line of one PO whose supplier SKU
 * disagrees with the PO supplier's link. One batched read; a failed read flags
 * nothing, so it can never be the reason a PO does not open.
 */
export async function supplierSkuFlags(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped; see lib/sku-category.ts
  sb: any,
  args: { supplierId: string | null; companyId: number | null; lines: readonly SupplierSkuFlagLine[] },
): Promise<Map<string, SupplierSkuFlag>> {
  const out = new Map<string, SupplierSkuFlag>();
  if (!args.supplierId) return out;
  const lines = args.lines.filter(
    (l) => (l.material_kind ?? PRODUCT_KIND) === PRODUCT_KIND && text(l.item_code) && text(l.supplier_sku),
  );
  if (lines.length === 0) return out;
  try {
    const { data, error } = await readMfgProductBindings<{ item_code: string; supplier_sku: string | null }>(sb, {
      codes: lines.map((l) => String(l.item_code)),
      companyId: args.companyId,
      supplierId: args.supplierId,
      select: 'item_code, supplier_sku, is_main_supplier',
    });
    if (error) return out;
    const linked = new Map<string, string | null>();
    for (const b of data) if (!linked.has(b.item_code)) linked.set(b.item_code, b.supplier_sku);
    for (const l of lines) {
      const flag = supplierSkuFlag(l.supplier_sku, linked.get(String(l.item_code)) ?? null);
      if (flag) out.set(l.id, flag);
    }
  } catch {
    return new Map();
  }
  return out;
}

/**
 * The name a line PATCH stores when the item code moves and the caller left the
 * name as it was: the PO supplier's link name, else the product's. `undefined`
 * when the caller typed a name of their own, the code did not move, or the code
 * is not catalogued, so the PATCH keeps what it was given.
 */
export async function editedLineName(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped; see lib/sku-category.ts
  sb: any,
  args: { companyId: number | null; supplierId: string | null; prev: Record<string, unknown>; body: Record<string, unknown> },
): Promise<string | undefined> {
  const { prev, body } = args;
  if (body.itemCode === undefined) return undefined;
  const code = text(body.itemCode);
  if (!code || code === text(prev.item_code)) return undefined;
  if (body.materialName !== undefined && text(body.materialName) !== text(prev.material_name)) return undefined;
  if (String(body.materialKind ?? prev.material_kind ?? PRODUCT_KIND) !== PRODUCT_KIND) return undefined;
  try {
    if (args.supplierId) {
      const { data, error } = await readMfgProductBindings<{ item_code: string; material_name: string | null }>(sb, {
        codes: [code],
        companyId: args.companyId,
        supplierId: args.supplierId,
        select: 'item_code, material_name, is_main_supplier',
      });
      const linkName = error ? '' : text(data.find((b) => b.item_code === code)?.material_name);
      if (linkName) return linkName;
    }
    let q = pgrestIn(sb.from('mfg_products').select('code, name'), 'code', [code]);
    if (args.companyId != null) q = q.eq('company_id', args.companyId);
    const { data: products, error: productError } = await q;
    if (productError) return undefined;
    const name = text(((products ?? []) as Array<{ code: string; name: string | null }>).find((p) => p.code === code)?.name);
    return name || undefined;
  } catch {
    return undefined;
  }
}
