// ----------------------------------------------------------------------------
// collection-methods — the Collection & merchant report's By salesman view, once Methods & charges (owner
// 2026-12-04: 我需要看到这个人收了多少钱、多少 percent，然后他的收款是用什么方式去收的;
// then 按收钱日期). Per salesman, the money that came in during the period by the
// day it was paid, split into online, card and cash, and what the card money
// cost. The charge of a payment is its share of the merchant-report lines it
// was matched with in Merchant Recon: the lines' fees plus their shares of the
// report's statement charge, as the Merchant charges report counts them
// (docs/modules/accounting.md). Lines matched together share one cost over
// their gross. A payment matched to a card line is card money whatever it was
// keyed as; a card payment not matched yet has no charge until it is.
// ----------------------------------------------------------------------------

export type MethodChannel = 'online' | 'card' | 'cash';

/** One payment as the view reads it: the order's salesman, the method as keyed. */
export type MethodPaymentFact = {
  id: string; docNo: string; paidOn: string; amountSen: number;
  method: string; provider: string | null; months: number | null; onlineType: string | null;
  salespersonId: string | null; salesperson: string; orderCancelled: boolean;
};

/** A merchant-report line, with the lead of the lines it was matched together with (null = its own lead). */
export type MethodLine = { id: number; leadId: number | null; acquirer: string | null; grossSen: number; feeSen: number; statementShareSen: number };
export type MethodMatch = { rowId: number; paymentId: string; amountSen: number };

export type MethodPayment = {
  id: string; docNo: string; paidOn: string; channel: MethodChannel; how: string;
  amountSen: number; chargeSen: number | null; orderCancelled: boolean;
};
export type MethodRow = {
  salespersonId: string | null; salesperson: string;
  payments: number; collectedSen: number; onlineSen: number; cardSen: number; cashSen: number;
  chargeSen: number; chargePct: number; notMatched: number; notMatchedSen: number;
  list: MethodPayment[];
};
export type MethodReport = { from: string; to: string; rows: MethodRow[]; totals: MethodRow };

/** The methods that are not money coming in: a conversion moves money between orders, an AutoCount import books nothing (acc/payments). */
export const NOT_MONEY_IN = ['converted', 'imported'] as const;

const CARD_METHODS = new Set(['merchant', 'installment']);

/** What each matched payment's card money cost, in sen, and the acquirer that carried it. */
export function paymentCharges(lines: readonly MethodLine[], matches: readonly MethodMatch[]): Map<string, { chargeSen: number; acquirer: string | null }> {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const leadOf = (id: number): number => byId.get(id)?.leadId ?? id;
  const groups = new Map<number, { grossSen: number; costSen: number }>();
  for (const l of lines) {
    const g = groups.get(leadOf(l.id)) ?? { grossSen: 0, costSen: 0 };
    g.grossSen += l.grossSen;
    g.costSen += l.feeSen + l.statementShareSen;
    groups.set(leadOf(l.id), g);
  }
  const exact = new Map<string, { sen: number; acquirer: string | null }>();
  for (const m of matches) {
    const lead = leadOf(m.rowId);
    const g = groups.get(lead);
    const part = g && g.grossSen > 0 ? (g.costSen * m.amountSen) / g.grossSen : 0;
    const at = exact.get(m.paymentId) ?? { sen: 0, acquirer: byId.get(lead)?.acquirer ?? byId.get(m.rowId)?.acquirer ?? null };
    at.sen += part;
    exact.set(m.paymentId, at);
  }
  return new Map([...exact].map(([id, v]) => [id, { chargeSen: Math.round(v.sen), acquirer: v.acquirer }]));
}

const pct = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 10_000) / 100 : 0);

function describe(p: MethodPaymentFact, channel: MethodChannel, acquirer: string | null): string {
  if (channel === 'cash') return 'Cash';
  if (channel === 'online') return p.onlineType ? `Online · ${p.onlineType}` : 'Online';
  const kind = p.method === 'installment' ? 'Instalment' : 'Card';
  const parts = [kind, p.provider ?? acquirer ?? 'merchant not named'];
  if (p.method === 'installment' && p.months != null && p.months > 0) parts.push(`${p.months} months`);
  if (!CARD_METHODS.has(p.method)) parts.push(`keyed as ${p.method === 'transfer' ? 'online' : p.method}`);
  return parts.join(' · ');
}

const emptyRow = (salespersonId: string | null, salesperson: string): MethodRow => ({
  salespersonId, salesperson, payments: 0, collectedSen: 0, onlineSen: 0, cardSen: 0, cashSen: 0,
  chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0, list: [],
});

function add(row: MethodRow, p: MethodPayment): void {
  row.payments += 1;
  row.collectedSen += p.amountSen;
  if (p.channel === 'online') row.onlineSen += p.amountSen;
  else if (p.channel === 'card') row.cardSen += p.amountSen;
  else row.cashSen += p.amountSen;
  if (p.chargeSen != null) row.chargeSen += p.chargeSen;
  else if (p.channel === 'card') { row.notMatched += 1; row.notMatchedSen += p.amountSen; }
}

/** The view: one row per salesman, most money first, and the total of every row. */
export function buildCollectionMethods(
  from: string, to: string,
  payments: readonly MethodPaymentFact[],
  charges: ReadonlyMap<string, { chargeSen: number; acquirer: string | null }>,
): MethodReport {
  const bySeller = new Map<string, MethodRow>();
  const totals = emptyRow(null, 'Total');
  const ordered = [...payments].sort((a, b) => a.paidOn.localeCompare(b.paidOn) || a.docNo.localeCompare(b.docNo) || a.id.localeCompare(b.id));
  for (const p of ordered) {
    const card = charges.get(p.id) ?? null;
    const channel: MethodChannel = card || CARD_METHODS.has(p.method) ? 'card' : p.method === 'cash' ? 'cash' : 'online';
    const line: MethodPayment = {
      id: p.id, docNo: p.docNo, paidOn: p.paidOn, channel, how: describe(p, channel, card?.acquirer ?? null),
      amountSen: p.amountSen, chargeSen: channel === 'card' ? (card ? card.chargeSen : null) : 0, orderCancelled: p.orderCancelled,
    };
    const key = p.salespersonId ?? `agent:${p.salesperson}`;
    const row = bySeller.get(key) ?? emptyRow(p.salespersonId, p.salesperson);
    add(row, line);
    row.list.push(line);
    bySeller.set(key, row);
    add(totals, line);
  }
  const rows = [...bySeller.values()].map((r) => ({ ...r, chargePct: pct(r.chargeSen, r.collectedSen) }))
    .sort((a, b) => b.collectedSen - a.collectedSen || a.salesperson.localeCompare(b.salesperson));
  return { from, to, rows, totals: { ...totals, chargePct: pct(totals.chargeSen, totals.collectedSen) } };
}
