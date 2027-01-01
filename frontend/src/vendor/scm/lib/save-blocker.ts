/** A record the user can open to clear what blocked a save. */
export type BlockerLink = { href: string; label: string };

/** Failures with the same `key` share one explanation (`summary`) in a bulk save. */
export type BlockerGroup = { key: string; summary: string };

/** A price somebody else changed while this one was typed, and what it is now. */
export type PriceClash = { field: string; current?: number | null; height?: string; tier?: string; part?: string };

export type SaveBlocker = { message: string; links: BlockerLink[]; group: BlockerGroup | null; clashes?: PriceClash[] };

type Body = {
  error?: unknown;
  reason?: unknown;
  conflicts?: Array<{ supplierId?: unknown; supplierName?: unknown }>;
  existingSku?: { id?: unknown; code?: unknown };
  clashes?: PriceClash[];
};

/** Reads a refused SKU save (ticket HC-0298): the backend's plain reason, plus a
 *  link to the supplier binding or the SKU that blocks a code rename. */
export function skuSaveBlocker(body: string): SaveBlocker | null {
  let j: Body;
  try { j = JSON.parse(body) as Body; } catch { return null; }
  const reason = typeof j.reason === 'string' ? j.reason : '';
  if (j.error === 'rename_binding_conflict' && reason) {
    const names = new Map<string, string>();
    for (const c of j.conflicts ?? []) {
      const id = typeof c.supplierId === 'string' ? c.supplierId : null;
      if (!id || names.has(id)) continue;
      names.set(id, typeof c.supplierName === 'string' ? c.supplierName : 'the supplier');
    }
    const ids = [...names.keys()].sort();
    const links = ids.map((id) => ({
      href: `/scm/suppliers/${encodeURIComponent(id)}?tab=sku-pricing`,
      label: `Open ${names.get(id) ?? 'the supplier'} - SKU Pricing`,
    }));
    const who = ids.map((id) => names.get(id)).join(', ');
    return {
      message: reason,
      links,
      group: {
        key: `binding:${ids.join(',')}`,
        summary: `The new codes below already have their own supplier price under ${who}, and each SKU has one too. `
          + 'Delete or merge the ones under the new codes on the supplier\'s SKU Pricing tab, then rename.',
      },
    };
  }
  if (j.error === 'duplicate_code' && typeof j.existingSku?.code === 'string') {
    const code = j.existingSku.code;
    return {
      message: `Another SKU already uses the code "${code}".`,
      links: [{ href: `/scm/products?q=${encodeURIComponent(code)}`, label: `Open the SKU ${code}` }],
      group: null,
    };
  }
  if (j.error === 'price_changed' && reason) {
    return {
      message: `${reason} Press Save again to use your price instead, or Cancel to keep this one.`,
      links: [],
      group: null,
      clashes: j.clashes ?? [],
    };
  }
  if (j.error === 'product_busy' && reason) return { message: reason, links: [], group: null };
  if (j.error === 'rename_code_taken' && reason) return { message: reason, links: [], group: null };
  return null;
}

/** A save failure whose message comes with records to open. */
export class SaveFailedError extends Error {
  readonly links: BlockerLink[];
  readonly group: BlockerGroup | null;
  readonly clashes: PriceClash[];
  constructor(message: string, links: BlockerLink[], group: BlockerGroup | null, clashes: PriceClash[]) {
    super(message);
    this.name = 'SaveFailedError';
    this.links = links;
    this.group = group;
    this.clashes = clashes;
  }
}

export function blockerLinksOf(e: unknown): BlockerLink[] {
  return e instanceof SaveFailedError ? e.links : [];
}

export function blockerGroupOf(e: unknown): BlockerGroup | null {
  return e instanceof SaveFailedError ? e.group : null;
}

export function priceClashesOf(e: unknown): PriceClash[] {
  return e instanceof SaveFailedError ? e.clashes : [];
}

/** One row of a bulk save that did not save. */
export type SaveFailure = { id: string; message: string; links: BlockerLink[]; group: BlockerGroup | null; clashes?: PriceClash[]; newCode: string | null };

/** One explanation in the bulk-save message and the SKUs it covers. */
export type FailureGroup = { text: string; skus: Array<{ code: string; newCode: string | null }>; links: BlockerLink[] };

/** Folds failures with the same cause into one explanation, so five SKUs blocked
 *  by one supplier read as one reason, one list and one link. A cause met by a
 *  single SKU keeps that SKU's own message. Groups keep the order first seen. */
export function groupSaveFailures(failures: SaveFailure[], codeOf: (id: string) => string): FailureGroup[] {
  const byKey = new Map<string, { failures: SaveFailure[] }>();
  for (const f of failures) {
    const key = f.group?.key ?? `msg:${f.message}`;
    const g = byKey.get(key) ?? { failures: [] };
    g.failures.push(f);
    byKey.set(key, g);
  }
  return [...byKey.values()].map(({ failures: fs }) => {
    const first = fs[0];
    const links = new Map<string, BlockerLink>();
    for (const f of fs) for (const l of f.links) links.set(l.href, l);
    return {
      text: fs.length > 1 && first.group ? first.group.summary : first.message,
      skus: fs.map((f) => ({ code: codeOf(f.id), newCode: f.newCode })),
      links: [...links.values()],
    };
  });
}
