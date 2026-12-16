import { activeCompanySql } from './companyScope';
import { loadAllFairs, type FairDb } from './fair-binding';
import { chunkIn, paginateAll } from './paginate-all';
import { loadCompanyShowrooms } from './showroom-project';
import { fairOnIn, feeOf, placeOfAll, placeOfOrder, placerOf, unitsOf, type OrderAt, type PlacedLeg, type ShowroomUnit } from './department-showrooms';
import type { Place, Placer } from './department-pnl';
import { MONEY_AT_TABLE } from '../../acc/money-at-company-keys';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the scm lib layer */
type Db = any;
type Row = Record<string, any>;

/** The company's places: the showrooms its page names (Others last), the months its fairs are on, and where an order was sold. */
export type Showrooms = { units: ShowroomUnit[]; unitOf: ReadonlyMap<number, string>; fairOn: (month: string) => boolean; placeOf: (o: OrderAt) => Place };

const failed = (what: string, r: { error: { message: string } | null; truncated: boolean }): string | null =>
  (r.error ? `${what}: ${r.error.message}` : r.truncated ? `${what}: more rows than one read takes` : null);

/** The company's showrooms and fairs (public.projects, through env.DB), or null when it has no Showroom project: its
    Showroom stays one (lib/department-showrooms.ts). `c` is the route's context. */
export async function loadShowroomsOf(c: any, companyId: number): Promise<{ ok: true; at: Showrooms | null } | { ok: false; reason: string }> {
  const db = c.env?.DB as (D1Database & FairDb) | undefined;
  if (!db) return { ok: false, reason: 'the projects are not reachable from here' };
  try {
    const [all, fairs] = await Promise.all([loadCompanyShowrooms(db, companyId), loadAllFairs(db, activeCompanySql(c, 'p.company_id'))]);
    const { units, unitOf } = unitsOf(all);
    if (units.length === 1) return { ok: true, at: null };
    const showrooms = all.filter((s) => s.live);
    return { ok: true, at: { units, unitOf, fairOn: fairOnIn(fairs), placeOf: (o) => placeOfOrder(o, { showrooms, unitOf, fairs }) } };
  } catch (e) {
    return { ok: false, reason: String((e as Error | null)?.message ?? e) };
  }
}

type FeeLeg = { sourceDocNo?: string | null };

async function loadFeePlaces(sb: Db, companyId: number, at: Showrooms, legs: readonly FeeLeg[]): Promise<{ ok: true; places: Map<string, Place> } | { ok: false; reason: string }> {
  const fees = new Map([...new Set(legs.map((l) => l.sourceDocNo ?? ''))].flatMap((doc) => { const f = feeOf(doc); return f ? [[doc, f] as const] : []; }));
  const idsOf = (of: 'report' | 'heldElsewhere'): number[] => [...new Set([...fees.values()].filter((f) => f.of === of).map((f) => f.id))];
  const [matches, held] = await Promise.all([
    chunkIn<Row, number>(idsOf('report'), (b, lo, hi) => sb.from('acc_settlement_matches').select('id, settlement_row_id, doc_no')
      .eq('company_id', companyId).in('settlement_row_id', b).order('id').range(lo, hi)),
    chunkIn<Row, number>(idsOf('heldElsewhere'), (b, lo, hi) => sb.from(MONEY_AT_TABLE).select('id, doc_no')
      .eq('company_id', companyId).in('id', b).order('id').range(lo, hi)),
  ]);
  const readFail = failed('card report matches', matches) ?? failed('money another company holds', held);
  if (readFail) return { ok: false, reason: readFail };
  const docsOf = new Map<string, string[]>();
  const add = (of: string, id: unknown, doc: unknown) => {
    if (doc == null || doc === '') return;
    docsOf.set(`${of}:${String(id)}`, [...(docsOf.get(`${of}:${String(id)}`) ?? []), String(doc)]);
  };
  for (const m of matches.data) add('report', m.settlement_row_id, m.doc_no);
  for (const h of held.data) add('heldElsewhere', h.id, h.doc_no);
  const orders = await chunkIn<Row>([...new Set([...docsOf.values()].flat())], (b, lo, hi) => sb.from('mfg_sales_orders')
    .select('doc_no, project_id, venue, so_date, company_id').eq('company_id', companyId).in('doc_no', b).order('doc_no').range(lo, hi));
  const ordersFail = failed("the card fees' orders", orders);
  if (ordersFail) return { ok: false, reason: ordersFail };
  const placeOfDoc = new Map(orders.data.map((o) => [String(o.doc_no), at.placeOf(o as OrderAt)] as const));
  return {
    ok: true,
    places: new Map([...fees].map(([doc, f]) => {
      const docs = docsOf.get(`${f.of}:${f.id}`) ?? [];
      const places = docs.flatMap((d) => { const p = placeOfDoc.get(d); return p ? [p] : []; });
      return [doc, placeOfAll(places.length === docs.length ? places : [])] as const;
    })),
  };
}

/** Where each line of the company's books counts (department-showrooms.ts placerOf), from the project written on it and,
    for a card fee, the orders it was charged for: its report line's matches, or the payment whose money another company
    holds. `accounts`: the showroom Finance keeps an account to; `legs`: the lines to be placed. */
export async function loadPlacer(
  sb: Db, companyId: number, at: Showrooms, accounts: ReadonlyMap<string, number>, legs: readonly FeeLeg[],
): Promise<{ ok: true; place: Placer<PlacedLeg> } | { ok: false; reason: string }> {
  const [tags, fees] = await Promise.all([
    paginateAll<Row>((lo, hi) => sb.from('journal_entry_lines').select('id, project_id')
      .eq('company_id', companyId).not('project_id', 'is', null).order('id').range(lo, hi)),
    loadFeePlaces(sb, companyId, at, legs),
  ]);
  const tagsFail = failed("the ledger lines' projects", tags);
  if (tagsFail) return { ok: false, reason: tagsFail };
  if (!fees.ok) return fees;
  return {
    ok: true,
    place: placerOf({
      unitOf: at.unitOf,
      fairOn: at.fairOn,
      projectOfLine: new Map((tags.data ?? []).map((t) => [String(t.id), Number(t.project_id)] as const)),
      unitOfAccount: new Map([...accounts].flatMap(([code, id]) => { const unit = at.unitOf.get(id); return unit === undefined ? [] : [[code, unit] as const]; })),
      placeOfFee: fees.places,
    }),
  };
}
