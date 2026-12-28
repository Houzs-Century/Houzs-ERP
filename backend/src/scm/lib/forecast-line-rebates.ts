import { rebateMonths, rebateTerms, type SupplierRebateRule } from './supplier-rebates';
import { loadRebateIncome, loadRebateInputs } from './supplier-rebates-load';
import type { LineRebate } from '../shared/forecast-auto';
import { blockOfSection, isPurchaseAccount, type ForecastAccount } from '../shared/forecast-pnl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client is untyped here, as in the accounting routes that pass it
type Sb = any;

/** The suppliers' rebates of the worked-out forecast; `drByAccount`: what their own credit notes book on other income over the
    window, debit less credit, which the averages leave out. */
export type LineRebates = { rebates: LineRebate[]; drByAccount: Record<string, number> };

/** Each rule's rebates as the forecast works them out (owner 2026-12-28): its terms and the shares it gave over the window, the
    line of other income its supplier's rebate notes are on, and the purchase lines its goods are on, the accessories' apart. A
    supplier with no such note yet has no line to be on. A failed read says why. */
export async function loadLineRebates(sb: Sb, companyId: number, a: {
  rules: readonly SupplierRebateRule[]; accounts: readonly ForecastAccount[]; accessories: readonly string[]; window: { from: string; to: string; months: string[] };
}): Promise<({ ok: true } & LineRebates) | { ok: false; reason: string }> {
  const rules = a.rules.filter((r) => r.sponsorBp > 0 || r.salesTiers.length > 0);
  if (rules.length === 0) return { ok: true, rebates: [], drByAccount: {} };
  const { from, to, months } = a.window;
  const { data, error } = await sb.from('suppliers').select('id, code').eq('company_id', companyId).in('code', rules.map((r) => r.supplierCode));
  if (error) return { ok: false, reason: `suppliers: ${String((error as { message?: string }).message ?? error)}` };
  const idOf = new Map(((data ?? []) as Array<{ id: string; code: string }>).map((s) => [String(s.code), String(s.id)] as const));
  const income = a.accounts.filter((x) => blockOfSection(x.section) === 'otherIncome').map((x) => x.code);
  const goods = a.accounts.filter((x) => isPurchaseAccount(x) && !a.accessories.includes(x.code)).map((x) => x.code);
  const [booked, inputs] = await Promise.all([
    loadRebateIncome(sb, companyId, [...idOf.values()], income, from, to),
    Promise.all(rules.map((r) => loadRebateInputs(sb, companyId, r, from, to, false))),
  ]);
  if (!booked.ok) return booked;
  const rebates: LineRebate[] = [];
  for (const [i, rule] of rules.entries()) {
    const read = inputs[i]!;
    if (!read.ok) return read;
    const supplierId = idOf.get(rule.supplierCode);
    const account = supplierId && booked.accountOf.get(supplierId);
    if (!supplierId || !account) continue;
    rebates.push({ ...rebateTerms(rule, rebateMonths(rule, months, read.inputs.lines, read.inputs.notes, [])), supplierId, account, goods });
  }
  return { ok: true, rebates, drByAccount: booked.drByAccount };
}
