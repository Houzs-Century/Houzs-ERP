import type { DeadWhy } from './dead-stock-queries';

const SHORT: Record<string, string> = {
  'Opening stock from AutoCount (before the ERP)': 'AutoCount opening',
  'Stock PO with no order': 'Stock PO, no order',
};

/** PURE. The one-line label of a cause ("AutoCount opening", "SO cancelled"). */
export const whyShort = (cause: string): string => SHORT[cause] ?? cause;

/** PURE. The row's one primary reason (the backend orders causes by the owner priority) and the notes behind it. */
export function primaryWhy(why: readonly DeadWhy[] | undefined): { primary: DeadWhy | null; notes: string[] } {
  const first = why?.[0] ?? null;
  const notes = (why ?? []).slice(1).map((w) => (w.cause === 'Opening stock from AutoCount (before the ERP)' ? 'entered at AutoCount opening' : whyShort(w.cause)));
  return { primary: first, notes };
}

/** PURE. The full tooltip text: the primary cause, its documents and the notes. */
export function whyTooltip(why: readonly DeadWhy[] | undefined): string {
  const { primary, notes } = primaryWhy(why);
  if (!primary) return '';
  const docs = primary.docs.map((d) => d.no).join(', ');
  return [`${primary.cause}${docs ? `: ${docs}` : ''}`, ...notes.map((n) => `Note: ${n}`)].join('\n');
}
