// ----------------------------------------------------------------------------
// forecast-fairs — what the Forecast P&L's Performance view (owner 2026-12-03)
// takes from Finance's own setup:
//
//   · how the company sells: at fairs, its Department P&L plan's selling
//     department being Exhibition (Houzs), or in its showrooms and at fairs
//     alike (2990; owner 2026-12-28: 「performance 要by each showroom +
//     exhibition」, forecast-places.ts), whose view reads no fairs' lines.
//   · which accounts each fairs' line stands in for, so they are not counted
//     twice: every sales line; the purchase lines an item group's goods post to
//     (acc_item_group_accounts); the accounts the chart files under each event
//     row (accounts.pms_row, the same mapping that fills the event page) but the
//     transport fee's, which the fairs carry no line for (owner 2026-12-11); the
//     accounts the Department P&L's merchandise rate replaces
//     (acc_department_settings.charges);
//   · the suppliers' rebate terms (acc_department_settings.supplier_rebates) and
//     the purchase lines the accessories are on, no part of what they follow.
//
// Every read names the company.
// ----------------------------------------------------------------------------

import { parsePlan } from './department-rows';
import { parseChargeAccounts } from './department-charges';
import { sellsInShowrooms } from './department-showrooms';
import { isPmsRow } from './event-accounts';
import { isAccessoryGroup, parseSupplierRebates, type SupplierRebateRule } from './supplier-rebates';
import { blockOfSection, type FairStandIn, type FairStandIns, type ForecastAccount } from '../shared/forecast-pnl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client is untyped here, as in the accounting routes that pass it
type Sb = any;
const failed = (e: unknown): string => String((e as { message?: string }).message ?? e);

/** How the company sells, by its Department P&L plan (one with no plan of its own takes the default, which sells through
    Exhibition). */
export type HowItSells = { sellsAtFairs: boolean; sellsInShowrooms: boolean };
export function howItSells(plan: unknown): HowItSells {
  const parsed = parsePlan(plan);
  return { sellsAtFairs: parsed.selling === 'exhibition', sellsInShowrooms: sellsInShowrooms(parsed) };
}

/** An item group and the accounts Finance bound it to (scm.acc_item_group_accounts); '' where it has none. */
export type GroupAccounts = { group: string; sales: string; purchase: string };

export type FairSetup = HowItSells & {
  groups: GroupAccounts[];
  pmsRows: Array<{ account_code: string; pms_row: string | null }>;
  goods: string[];
  merchandise: string[];
  rebateRules: SupplierRebateRule[];
  accessories: string[];
};

export async function loadHowItSells(sb: Sb, companyId: number): Promise<({ ok: true } & HowItSells) | { ok: false; reason: string }> {
  const { data, error } = await sb.from('acc_department_settings').select('plan').eq('company_id', companyId).maybeSingle();
  if (error) return { ok: false, reason: `Department P&L settings: ${failed(error)}` };
  return { ok: true, ...howItSells((data as { plan?: unknown } | null)?.plan) };
}

/** The setup the stand-ins and the suppliers' rebates are worked out from. A failed read says which. */
export async function loadFairSetup(sb: Sb, companyId: number): Promise<({ ok: true } & FairSetup) | { ok: false; reason: string }> {
  const [set, chart, bound] = await Promise.all([
    sb.from('acc_department_settings').select('plan, charges, supplier_rebates').eq('company_id', companyId).maybeSingle(),
    sb.from('accounts').select('account_code, pms_row').eq('company_id', companyId),
    sb.from('acc_item_group_accounts').select('group_code, sales_account, purchase_account').eq('company_id', companyId),
  ]);
  if (set.error) return { ok: false, reason: `Department P&L settings: ${failed(set.error)}` };
  if (chart.error) return { ok: false, reason: `chart of accounts: ${failed(chart.error)}` };
  if (bound.error) return { ok: false, reason: `item groups: ${failed(bound.error)}` };
  const s = set.data as { plan?: unknown; charges?: unknown; supplier_rebates?: unknown } | null;
  const text = (v: string | null): string => String(v ?? '').trim();
  const groups = ((bound.data ?? []) as Array<{ group_code: string | null; sales_account: string | null; purchase_account: string | null }>)
    .map((b): GroupAccounts => ({ group: text(b.group_code), sales: text(b.sales_account), purchase: text(b.purchase_account) }));
  const goods = groups.filter((b) => b.purchase !== '');
  return {
    ok: true,
    ...howItSells(s?.plan),
    pmsRows: ((chart.data ?? []) as Array<{ account_code: string; pms_row: string | null }>).filter((r) => r.pms_row != null && r.pms_row !== ''),
    groups,
    goods: [...new Set(goods.map((b) => b.purchase))],
    merchandise: parseChargeAccounts(s?.charges).merchandise,
    rebateRules: parseSupplierRebates(s?.supplier_rebates),
    accessories: [...new Set(goods.filter((b) => isAccessoryGroup(b.group)).map((b) => b.purchase))],
  };
}

/** The forecast lines each fairs' line stands in for. Only lines the forecast carries
    (active P&L leaves) are named; each list is in code order. */
export function fairStandIns(accounts: ForecastAccount[], setup: Pick<FairSetup, 'pmsRows' | 'goods' | 'merchandise'>): FairStandIns {
  const lines = new Set(accounts.map((a) => a.code));
  const out: Record<FairStandIn, Set<string>> = {
    sales: new Set(), goods: new Set(), rental: new Set(), setup: new Set(),
    transport_setup_dismantle: new Set(), commission: new Set(), merchandise: new Set(), others: new Set(),
  };
  for (const a of accounts) if (blockOfSection(a.section) === 'tradingIncome') out.sales.add(a.code);
  for (const code of setup.goods) if (lines.has(code)) out.goods.add(code);
  for (const r of setup.pmsRows) if (isPmsRow(r.pms_row) && r.pms_row !== 'transport_fee' && lines.has(r.account_code)) out[r.pms_row].add(r.account_code);
  for (const code of setup.merchandise) if (lines.has(code)) out.merchandise.add(code);
  const result: FairStandIns = {};
  for (const [k, codes] of Object.entries(out) as Array<[FairStandIn, Set<string>]>) if (codes.size > 0) result[k] = [...codes].sort();
  return result;
}
