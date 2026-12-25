/* eslint-disable @typescript-eslint/no-explicit-any -- Hono's context and the PostgREST client, untyped as in the neighbouring accounting routes */
import { cachedSwr } from '../lib/kv-swr';
import { paginateAll } from '../lib/paginate-all';
import { countsInTheBooks } from '../../acc/reversal-pairs';
import { wholeRead } from '../../acc/ledger-reads';
import { RELEASE_SOURCE } from '../../acc/commission-bills';
import { loadReleaseData, loadReleaseSettings } from '../../acc/commission-release';
import { monthsWithoutBill, releaseWorked, standInBill, type ReleaseSource, type StandIn } from '../../acc/commission-estimate';
import { estimateMonths, lastDayOf, monthBefore } from '../../acc/expense-estimates';
import { openMonthsPerOrder } from './acc-event-commission';

const SOFT_SECONDS = 15 * 60;
const HARD_SECONDS = 7 * 86_400;

type Worked =
  | { ok: true; on: false }
  | { ok: true; on: true; code: string; worked: Array<[string, number]>; standIn: string[]; standInSen: Array<[string, number]> }
  | { ok: false; reason: string };

const failed = (e: unknown): string => String((e as { message?: string } | null)?.message ?? e);

async function workRelease(c: any, companyId: number, today: string): Promise<Worked> {
  const sb = c.get('supabase');
  const st = await loadReleaseSettings(sb, companyId);
  if (!st.ok) return st;
  if (!st.settings.on) return { ok: true, on: false };
  const [last, running] = estimateMonths(today);
  const data = await loadReleaseData(sb, companyId, st.settings.booksStart, running);
  if (!data.ok) return data;
  const input = data.data.input;
  const closeOf = new Map(input.closes.map((k) => [k.month, k]));
  const missing = data.data.prepaid.length === 0 ? [] : monthsWithoutBill(input.prepaid, input.booksStart, running);
  const closed: StandIn[] = missing.flatMap((m) => {
    const k = closeOf.get(m);
    return k ? [{ month: m, perOrder: k.perOrder }] : [];
  });
  const open = missing.filter((m) => !closeOf.has(m) && m >= monthBefore(last));
  const live = open.length > 0 ? await openMonthsPerOrder(c, companyId, open) : { ok: true as const, months: [] };
  if (!live.ok) return live;
  const standIns = [...closed, ...live.months].sort((a, b) => a.month.localeCompare(b.month));
  return {
    ok: true, on: true, code: data.data.roles.COMMISSION_EXPENSE,
    worked: [...releaseWorked(input, standIns)].filter(([m]) => m >= monthBefore(last)),
    standIn: standIns.map((s) => s.month),
    standInSen: standIns.map((s) => [s.month, standInBill(s)]),
  };
}

async function postedRelease(sb: any, companyId: number, code: string, from: string, to: string): Promise<{ ok: true; byMonth: Map<string, number> } | { ok: false; reason: string }> {
  const { data, error } = await wholeRead(paginateAll<Record<string, unknown>>((lo, hi) => sb.from('v_gl_entries')
    .select('line_id, entry_date, debit_sen, credit_sen, posted, reversed, reversed_by_je')
    .eq('company_id', companyId).eq('account_code', code).eq('source_type', RELEASE_SOURCE)
    .gte('entry_date', from).lte('entry_date', to)
    .order('line_id').range(lo, hi)));
  if (error) return { ok: false, reason: `commission released: ${failed(error)}` };
  const byMonth = new Map<string, number>();
  for (const r of data ?? []) {
    if (!countsInTheBooks(r as { posted?: boolean | null; reversed?: boolean | null; reversed_by_je?: string | null })) continue;
    const ym = String(r.entry_date ?? '').slice(0, 7);
    byMonth.set(ym, (byMonth.get(ym) ?? 0) + Number(r.debit_sen ?? 0) - Number(r.credit_sen ?? 0));
  }
  return { ok: true, byMonth };
}

/** The commission estimate's reads (acc/commission-estimate.ts) for one request of a P&L route. The release
    worked out with a stand-in for each month since the books' start that no bill names (a closed month's from
    its close, an open one's from the Event Commission now, the latest three months only) is heavy, so it is
    kept in SESSION_CACHE per company and running month: younger than 15 minutes it is served as it is, older it is served while
    it is worked out again in the background. What the release has posted is read fresh every time, so a month
    the nightly release books again is never counted twice. */
export function releaseSourceOf(c: any, companyId: number): ReleaseSource {
  const memo = new Map<string, ReturnType<ReleaseSource>>();
  return (today) => {
    const hit = memo.get(today);
    if (hit) return hit;
    const [last, running] = estimateMonths(today);
    const p = (async () => {
      let waitUntil: ((x: Promise<unknown>) => void) | null = null;
      try { const ec = c.executionCtx; waitUntil = (x) => ec.waitUntil(x); } catch { waitUntil = null; }
      const { result } = await cachedSwr<Worked>({
        kv: c.env?.SESSION_CACHE,
        key: `swr:commission-estimate:v2:${companyId}:${running}`,
        softSeconds: SOFT_SECONDS,
        hardSeconds: HARD_SECONDS,
        compute: () => workRelease(c, companyId, today).catch((e: unknown): Worked => ({ ok: false, reason: failed(e) })),
        cacheable: (r) => r.ok,
        waitUntil,
      });
      if (!result.ok) return result;
      if (!result.on) return { ok: true as const, read: null };
      const posted = await postedRelease(c.get('supabase'), companyId, result.code, `${last}-01`, lastDayOf(running));
      if (!posted.ok) return posted;
      return { ok: true as const, read: { code: result.code, worked: new Map(result.worked), standIn: result.standIn, standInSen: new Map(result.standInSen), posted: posted.byMonth } };
    })();
    memo.set(today, p);
    return p;
  };
}
