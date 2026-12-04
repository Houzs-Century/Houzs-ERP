export type SupplierSkuFlag =
  | { kind: 'differs'; lineSku: string; linkedSku: string }
  | { kind: 'unlinked'; lineSku: string };

/** What a flagged PO line says under its item (owner decision 2026-12-02, HC-PO-2611-387). */
export function supplierSkuFlagText(flag: SupplierSkuFlag): string {
  if (flag.kind === 'differs') {
    return `Supplier SKU ${flag.lineSku} does not match this item. Its linked SKU for this supplier is ${flag.linkedSku}.`;
  }
  return `Supplier SKU ${flag.lineSku} is not linked to this item for this supplier. Check the item code.`;
}

/** The one-line notice for a PO with flagged lines, or null when it has none. */
export function supplierSkuFlagNotice(lines: ReadonlyArray<{ supplier_sku_flag?: SupplierSkuFlag | null } | null | undefined>): string | null {
  const n = lines.filter((l) => l?.supplier_sku_flag).length;
  if (n === 0) return null;
  return `${n} line${n === 1 ? ' has' : 's have'} a supplier SKU that does not match the item. Check the item code and supplier SKU before sending.`;
}
