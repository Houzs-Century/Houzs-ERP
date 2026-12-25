export type MrpOrderResult = {
  created?: Array<{ poNumber: string }>;
  dropped?: Array<{ lineCount: number }>;
};

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What Proceed PO did, for the person who pressed it. The server saves one PO per
 *  supplier and can fail on some of them: those are said, never left out. */
export function mrpOrderNotice(res: MrpOrderResult): { kind: 'created' | 'info'; title: string; body: string } {
  const created = res.created ?? [];
  const missed = res.dropped ?? [];
  const numbers = created.map((p) => p.poNumber).join(', ');
  const lines = missed.reduce((n, d) => n + d.lineCount, 0);
  if (created.length === 0) {
    return missed.length === 0
      ? { kind: 'info', title: 'Nothing to order', body: 'Nothing in this selection still needs ordering.' }
      : { kind: 'info', title: 'No POs created', body: `${count(missed.length, 'PO')} could not be saved, so nothing was ordered. Proceed again, and tell IT if it happens again.` };
  }
  if (missed.length === 0) {
    return { kind: 'created', title: `Successfully created ${count(created.length, 'PO')}`, body: numbers };
  }
  return {
    kind: 'created',
    title: `${count(created.length, 'PO')} created, ${missed.length} not created`,
    body: `Created: ${numbers}.\n\n${count(missed.length, 'PO')} with ${count(lines, 'line')} could not be saved. The lines are still short on this page: select them and proceed again.`,
  };
}
