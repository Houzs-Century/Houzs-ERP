/** A record the user can open to clear what blocked a save. */
export type BlockerLink = { href: string; label: string };

export type SaveBlocker = { message: string; links: BlockerLink[] };

type Body = {
  error?: unknown;
  reason?: unknown;
  conflicts?: Array<{ supplierId?: unknown; supplierName?: unknown }>;
  existingSku?: { id?: unknown; code?: unknown };
};

/** Reads a refused SKU save (ticket HC-0298): the backend's plain reason, plus a
 *  link to the supplier binding or the SKU that blocks a code rename. */
export function skuSaveBlocker(body: string): SaveBlocker | null {
  let j: Body;
  try { j = JSON.parse(body) as Body; } catch { return null; }
  const reason = typeof j.reason === 'string' ? j.reason : '';
  if (j.error === 'rename_binding_conflict' && reason) {
    const seen = new Set<string>();
    const links: BlockerLink[] = [];
    for (const c of j.conflicts ?? []) {
      const id = typeof c.supplierId === 'string' ? c.supplierId : null;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name = typeof c.supplierName === 'string' ? c.supplierName : 'the supplier';
      links.push({ href: `/scm/suppliers/${encodeURIComponent(id)}?tab=sku-pricing`, label: `Open ${name} - SKU Pricing` });
    }
    return { message: reason, links };
  }
  if (j.error === 'duplicate_code' && typeof j.existingSku?.code === 'string') {
    const code = j.existingSku.code;
    return {
      message: `Another SKU already uses the code "${code}".`,
      links: [{ href: `/scm/products?q=${encodeURIComponent(code)}`, label: `Open the SKU ${code}` }],
    };
  }
  if (j.error === 'rename_code_taken' && reason) return { message: reason, links: [] };
  return null;
}

/** A save failure whose message comes with records to open. */
export class SaveFailedError extends Error {
  readonly links: BlockerLink[];
  constructor(message: string, links: BlockerLink[]) {
    super(message);
    this.name = 'SaveFailedError';
    this.links = links;
  }
}

export function blockerLinksOf(e: unknown): BlockerLink[] {
  return e instanceof SaveFailedError ? e.links : [];
}
