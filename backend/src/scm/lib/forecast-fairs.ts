// ----------------------------------------------------------------------------
// forecast-fairs — what the Forecast P&L's Performance view (owner 2026-12-03)
// takes from Finance's own setup:
//
//   · whether the company sells at fairs: its Department P&L plan's selling
//     department is Exhibition (Houzs). 2990 sells in its showroom, so its
//     forecast keeps one view (「先只做 Houzs」).
//   · which accounts each fairs' line stands in for, so they are not counted
//     twice: every sales line; the purchase lines an item group's goods post to
//     (acc_item_group_accounts); the accounts the chart files under each event
//     row (accounts.pms_row, the same mapping that fills the event page) but the
//     transport fee's, which the fairs carry no line for (owner 2026-12-11); the
//     accounts the Department P&L's merchandise rate replaces
//     (acc_department_settings.charges).
//
// Every read names the company.
// ----------------------------------------------------------------------------

import { parsePlan } from './department-rows';
import { parseChargeAccounts } from './department-charges';
import { isPmsRow } from './event-accounts';
import { blockOfSection, type FairStandIn, type FairStandIns, type ForecastAccount } from '../shared/forecast-pnl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client is untyped here, as in the accounting routes that pass it
type Sb = any;
const failed = (e: unknown): string => String((e as { message?: string }).message ?? e);

export type FairSetup = {
  sellsAtFairs: boolean;
  pmsRows: Array<{ account_code: string; pms_row: string | null }>;
  goods: string[];
  merchandise: string[];
};

/** Whether the company sells at fairs: its Department P&L plan sells through Exhibition
    (a company with no plan of its own takes the default, which does). */
export async function loadSellsAtFairs(sb: Sb, companyId: number): Promise<{ ok: true; sellsAtFairs: boolean } | { ok: false; reason: string }> {
  const { data, error } = await sb.from('acc_department_settings').select('plan').eq('company_id', companyId).maybeSingle();
  if (error) return { ok: false, reason: `Department P&L settings: ${failed(error)}` };
  return { ok: true, sellsAtFairs: parsePlan((data as { plan?: unknown } | null)?.plan).selling === 'exhibition' };
}

/** The setup the stand-ins are worked out from. A failed read says which. */
export async function loadFairSetup(sb: Sb, companyId: number): Promise<({ ok: true } & FairSetup) | { ok: false; reason: string }> {
  const [set, chart, bound] = await Promise.all([
    sb.from('acc_department_settings').select('plan, charges').eq('company_id', companyId).maybeSingle(),
    sb.from('accounts').select('account_code, pms_row').eq('company_id', companyId),
    sb.from('acc_item_group_accounts').select('purchase_account').eq('company_id', companyId),
  ]);
  if (set.error) return { ok: false, reason: `Department P&L settings: ${failed(set.error)}` };
  if (chart.error) return { ok: false, reason: `chart of accounts: ${failed(chart.error)}` };
  if (bound.error) return { ok: false, reason: `item groups: ${failed(bound.error)}` };
  const s = set.data as { plan?: unknown; charges?: unknown } | null;
  return {
    ok: true,
    sellsAtFairs: parsePlan(s?.plan).selling === 'exhibition',
    pmsRows: ((chart.data ?? []) as Array<{ account_code: string; pms_row: string | null }>).filter((r) => r.pms_row != null && r.pms_row !== ''),
    goods: [...new Set(((bound.data ?? []) as Array<{ purchase_account: string | null }>).map((b) => String(b.purchase_account ?? '').trim()).filter((c) => c !== ''))],
    merchandise: parseChargeAccounts(s?.charges).merchandise,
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
