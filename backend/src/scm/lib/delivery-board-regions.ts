import { chunkIn, paginateAll } from './paginate-all';
import { scopeToAllowedCompanies, type CompanyScopeCtx } from './companyScope';
import { noteDegradedRead } from './read-failure';
import { canonicalizeMyState } from './canonical-state';
import { MAIN_CATEGORIES } from './so-readiness';

export type Region = string;

export const FALLBACK_DEFAULT_REGION = 'KL';
const FALLBACK_REGIONS: Array<{ key: Region; label: string }> = [
  { key: 'KL', label: 'KL/SEL' }, { key: 'NORTHERN', label: 'Northern' },
  { key: 'SOUTHERN', label: 'Southern' }, { key: 'EAST_COAST', label: 'East Coast' },
  { key: 'EM', label: 'East Malaysia' },
];

function normState(s: string | null | undefined): string {
  return (canonicalizeMyState(s) ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[._\-,/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export type RegionConfig = {
  regions: Array<{ key: Region; label: string }>;
  validCodes: Set<Region>;
  byState: Map<string, Region[]>;
};

export type RegionRow = { id: string; code: string | null; name: string | null; active?: boolean | null };
export type StateRegionRow = { state_key?: string | null; stateKey?: string | null; region_id?: string | null; regionId?: string | null };

/** The fold: region master rows (ordered sort_order, code) + state mapping rows. */
export function regionConfigFromRows(regRows: RegionRow[], mapRows: StateRegionRow[]): RegionConfig {
  const codeById = new Map<string, Region>();
  let regions: Array<{ key: Region; label: string }> = [];
  const validCodes = new Set<Region>();
  for (const r of regRows) {
    const code = (r.code ?? '').toUpperCase();
    if (!code) continue;
    codeById.set(r.id, code);
    if ((r.active ?? true) !== false) {
      /* DEDUPE by code: the board is a CROSS-COMPANY view, so this read spans
         both companies' region masters; post-mig-0176 each company carries
         its own copy of every bucket, so without this each chip rendered
         TWICE (owner screenshot 2026-07-24). codeById keeps EVERY row (both
         companies' ids) so state mappings from either company still resolve. */
      if (!validCodes.has(code)) {
        regions.push({ key: code, label: r.name ?? code });
        validCodes.add(code);
      }
    }
  }
  const byState = new Map<string, Region[]>();
  if (codeById.size > 0) {
    for (const row of mapRows) {
      const stateKey = row.stateKey ?? row.state_key ?? '';
      const code = codeById.get(row.regionId ?? row.region_id ?? '');
      if (!stateKey || !code) continue;
      const k = normState(stateKey);
      const arr = byState.get(k) ?? [];
      if (!arr.includes(code)) arr.push(code);
      byState.set(k, arr);
    }
  }
  if (regions.length === 0) {
    regions = [...FALLBACK_REGIONS];
    for (const r of FALLBACK_REGIONS) validCodes.add(r.key);
  }
  return { regions, validCodes, byState };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm service client
export async function loadRegionConfig(sb: any): Promise<RegionConfig> {
  let regRows: RegionRow[] = [];
  try {
    const { data, error } = await paginateAll<RegionRow & { sort_order?: number | null }>((from, to) =>
      sb.from('delivery_planning_regions')
        .select('id, code, name, sort_order, active')
        .order('sort_order', { ascending: true })
        .order('code', { ascending: true }).order('id')
        .range(from, to),
    );
    noteDegradedRead('delivery_planning_regions', error);
    regRows = data ?? [];
  } catch { }
  let mapRows: StateRegionRow[] = [];
  if (regRows.some((r) => (r.code ?? '') !== '')) {
    try {
      const { data, error } = await paginateAll<StateRegionRow>((from, to) =>
        sb.from('state_delivery_regions').select('state_key, country, region_id').order('id').range(from, to),
      );
      noteDegradedRead('state_delivery_regions', error);
      mapRows = data ?? [];
    } catch { }
  }
  return regionConfigFromRows(regRows, mapRows);
}

export function stateToRegionsFromConfig(
  cfg: RegionConfig,
  state: string | null | undefined,
  country?: string | null | undefined,
): Region[] {
  const sKey = normState(state);
  const cKey = normState(country);
  const hit = (sKey && cfg.byState.get(sKey)) || (cKey && cfg.byState.get(cKey)) || null;
  if (hit && hit.length > 0) return hit;
  const fallback = cfg.validCodes.has(FALLBACK_DEFAULT_REGION)
    ? FALLBACK_DEFAULT_REGION
    : (cfg.regions[0]?.key ?? FALLBACK_DEFAULT_REGION);
  return [fallback];
}

/** Virtual board bucket for dining orders, delivered by an outside logistics company (owner 2026-12-16). Not a region master row. */
export const DINING_REGION: Region = 'DINING';
const DINING_GROUP = 'dining';

/** Board buckets of an SO from its state regions and its non-cancelled lines' item_group:
 *  no dining line -> the state regions; dining with only minor lines -> DINING only;
 *  dining with a sofa / bedframe / mattress line -> the state regions and DINING. */
export function regionsWithDining(stateRegions: readonly Region[], lineGroups: ReadonlyArray<string | null | undefined>): Region[] {
  const groups = lineGroups.map((g) => (g ?? '').trim().toLowerCase());
  if (!groups.includes(DINING_GROUP)) return [...stateRegions];
  if (!groups.some((g) => MAIN_CATEGORIES.has(g.toUpperCase()))) return [DINING_REGION];
  return [...stateRegions.filter((r) => r !== DINING_REGION), DINING_REGION];
}

/** The board's chip list with the DINING bucket right after Singapore (or last when there is no SG). */
export function withDiningRegion(cfg: RegionConfig): RegionConfig {
  if (cfg.validCodes.has(DINING_REGION)) return cfg;
  const dining = { key: DINING_REGION, label: 'Dining' };
  const sgAt = cfg.regions.findIndex((r) => r.key === 'SG');
  const regions = sgAt >= 0
    ? [...cfg.regions.slice(0, sgAt + 1), dining, ...cfg.regions.slice(sgAt + 1)]
    : [...cfg.regions, dining];
  return { regions, validCodes: new Set([...cfg.validCodes, DINING_REGION]), byState: cfg.byState };
}

/** Key of an SO in the map loadDiningGroupsByDoc returns: company and doc number together. */
export const diningDocKey = (companyId: number | string | null | undefined, docNo: string | null | undefined): string =>
  `${String(companyId ?? '')}|${String(docNo ?? '')}`;

type DiningLineRow = { doc_no: string | null; company_id: number | string | null; item_group?: string | null };

/** The non-cancelled line groups of those SOs (by company and doc number) that carry a dining line, read only for the board's own doc numbers. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm service client
export async function loadDiningGroupsByDoc(sb: any, c: CompanyScopeCtx, docs: ReadonlyArray<{ doc_no: string | null; company_id: number | string | null }>): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const wanted = new Set(docs.map((d) => diningDocKey(d.company_id, d.doc_no)));
  const docNos = [...new Set(docs.map((d) => String(d.doc_no ?? '')).filter(Boolean))];
  if (docNos.length === 0) return out;
  const { data: diningRows, error: diningErr } = await chunkIn<DiningLineRow>(docNos, (batch, from, to) =>
    scopeToAllowedCompanies(
      sb.from('mfg_sales_order_items').select('doc_no, company_id').in('doc_no', batch).ilike('item_group', DINING_GROUP).eq('cancelled', false).order('doc_no').order('id'),
      c,
    ).range(from, to),
  );
  noteDegradedRead('so_lines_dining', diningErr);
  for (const r of diningRows) {
    const key = diningDocKey(r.company_id, r.doc_no);
    if (wanted.has(key)) out.set(key, []);
  }
  if (out.size === 0) return out;
  const hitDocs = [...new Set(diningRows.filter((r) => out.has(diningDocKey(r.company_id, r.doc_no))).map((r) => String(r.doc_no ?? '')))];
  const { data: lineRows, error: lineErr } = await chunkIn<DiningLineRow>(hitDocs, (batch, from, to) =>
    scopeToAllowedCompanies(
      sb.from('mfg_sales_order_items').select('doc_no, company_id, item_group').in('doc_no', batch).eq('cancelled', false).order('doc_no').order('id'),
      c,
    ).range(from, to),
  );
  noteDegradedRead('so_lines_dining', lineErr);
  for (const r of lineRows) out.get(diningDocKey(r.company_id, r.doc_no))?.push(String(r.item_group ?? ''));
  for (const [key, groups] of out) if (!groups.some((g) => g.trim().toLowerCase() === DINING_GROUP)) out.set(key, [DINING_GROUP, ...groups]);
  return out;
}
