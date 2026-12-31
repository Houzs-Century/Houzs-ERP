
import { countsInTheBooks } from '../../acc/reversal-pairs';
import { movementCountsAsOf, signedCost } from '../../acc/stock-close';
import { isConsignmentLotSource } from './inventory-movements';
import { parsePgrestInList } from './pgrest-in-list';

export type Row = Record<string, any>;

/** The `app_config` row of postage by SPX turned on (postage-switch.ts). Without it the switch is off. */
export const POSTAGE_ON: Row = { key: 'scm.postage_by_spx', value: '{"on":true,"by":"Mei"}', updated_at: '2026-12-31T01:00:00.000Z' };

/**
 * A UNIQUE index the fake should enforce on inserts.
 *
 * Declared by the caller rather than baked in, because a fake that invents
 * constraints is as misleading as one that ignores them. The one that matters
 * for the outbox is 0277's `autocount_outbox_dedupe_idx`: UNIQUE (dedupe_key)
 * WHERE status = 'pending' AND dedupe_key IS NOT NULL.
 */
export interface FakeUniqueIndex {
  table: string;
  column: string;
  covers?: (r: Row) => boolean;
  name?: string;
}

const EMBED_FK: Record<string, string> = {
  'purchase_order_items>mfg_sales_order_items': 'so_item_id',
  'purchase_order_items>purchase_orders': 'purchase_order_id',
  'delivery_order_items>mfg_sales_order_items': 'so_item_id',
  'acc_bank_statement_lines>acc_bank_statements': 'statement_id',
  'acc_payment_requests>ap_invoices': 'ap_invoice_id',
  'acc_payment_requests>payment_vouchers': 'pv_id',
};

const pick = (r: Row, col: string): unknown => {
  const arrow = col.match(ARROW_SPEC);
  if (arrow) return arrowMember(r, arrow)[1];
  const dot = col.indexOf('.');
  return dot < 0 ? r[col] : (r[col.slice(0, dot)] as Row | null | undefined)?.[col.slice(dot + 1)];
};

/** One PostgREST read a fake client answered, as the egress counter in
 *  @houzs-it/egress-tracking would see it, so a test can pin the bytes a handler pulls. */
export interface FakeRead {
  table: string;
  cols: string;
  rows: number;
  bytes: number;
}

/* owner 2026-12-16, the Supabase egress goal. PostgREST sends only the columns asked for, and the fake's `tables` carry
   whole rows, so a byte count taken off what the fake RETURNS would be the same
   whatever the select list says — it would score a narrowed read as no cheaper.
   `project` applies the select list the way the server does, so `reads` is a
   faithful model of the response body: a plain name, `alias:col->key` /
   `alias:col->>key` for a JSON member (`col->a->b` one further in), `*` for the
   lot. An embed (`a:t(...)`) is taken whole, which is all its own select list
   can be modelled as here. */
const ARROW_SPEC = /^(?:(\w+):)?(\w+)((?:->>?\w+)+)$/;
const arrowMember = (r: Row, [, alias, col, path]: RegExpMatchArray): [string, unknown] => {
  const keys = path!.split(/->>?/).slice(1);
  return [alias || keys.at(-1)!, keys.reduce<unknown>((v, key) => (v as Row | null | undefined)?.[key], r[col!])];
};

/** Answers a select naming a JSON member (`build_key:variants->buildKey`) with that
 *  member under its alias, the way PostgREST answers it, so code reading the alias
 *  sees what the server would hand it. Everything else on the row is still returned:
 *  this fake has never projected, and tightening that here would fail suites that are
 *  arguing about something else. Exported for the hand-rolled fakes in
 *  downstream-lock.line-freeze.test.ts and tests/soComboCostOrderDate.test.ts. */
export const withArrowAliases = <T extends Row | null>(r: T, cols: string): T => {
  if (!r || !cols.includes('->')) return r;
  const out: Row = { ...r };
  for (const spec of cols.split(',').map((s) => s.trim())) {
    const m = spec.match(ARROW_SPEC);
    if (m) { const [name, value] = arrowMember(r, m); out[name] = value; }
  }
  return out as T;
};

const project = (r: Row, cols: string): Row => {
  const specs = cols.split(',').map((s) => s.trim()).filter(Boolean);
  if (specs.length === 0 || specs.includes('*')) return r;
  const out: Row = {};
  for (const spec of specs) {
    if (spec.includes('(')) { const a = spec.split(':')[0]!.split('(')[0]!.trim(); out[a] = r[a]; continue; }
    const arrow = spec.match(ARROW_SPEC);
    if (arrow) { const [name, value] = arrowMember(r, arrow); out[name] = value; continue; }
    const name = spec.includes(':') ? spec.split(':')[0]!.trim() : spec;
    out[name] = r[spec.includes(':') ? spec.split(':')[1]!.trim() : spec];
  }
  return out;
};

/** The accounting read functions (owner 2026-12-21, migration 20261221T2000; the stock value, owner 2026-12-16),
 *  answered off the fake's own rows (v_gl_entries, inventory_movements) the way the SQL answers them, so a suite
 *  seeds one ledger and one stock however they are read. */
type ReadFunction = { table: string; answer: (rows: Row[], args: Record<string, unknown>) => Row[] };
const READ_FUNCTIONS: Partial<Record<string, ReadFunction>> = {
  acc_gl_sums: { table: 'v_gl_entries', answer: (ledger, a) => {
    const at = new Map<string, Row>();
    for (const r of ledger) {
      if (String(r.company_id) !== String(a.p_company_id) || !countsInTheBooks(r)) continue;
      const day = String(r.entry_date);
      if ((a.p_from != null && day < String(a.p_from)) || (a.p_to != null && day > String(a.p_to))) continue;
      const ym = a.p_by_month ? day.slice(0, 7) : null;
      const key = `${ym}|${r.account_code}`;
      const sum = at.get(key) ?? { ym, code: r.account_code, name: r.account_name ?? null, type: r.account_type ?? null, debit_sen: 0, credit_sen: 0 };
      sum.debit_sen += Number(r.debit_sen ?? 0);
      sum.credit_sen += Number(r.credit_sen ?? 0);
      at.set(key, sum);
    }
    return [...at.values()].sort((x, y) => String(x.ym).localeCompare(String(y.ym)) || String(x.code).localeCompare(String(y.code)));
  } },
  acc_gl_cash_lines: { table: 'v_gl_entries', answer: (ledger, a) => {
    const codes = new Set(JSON.parse(`[${String(a.p_codes).slice(1, -1)}]`) as string[]);
    const inRange = ledger.filter((r) => String(r.company_id) === String(a.p_company_id) && String(r.entry_date) >= String(a.p_from) && String(r.entry_date) <= String(a.p_to));
    const journals = new Set(inRange.filter((r) => codes.has(String(r.account_code))).map((r) => r.je_no));
    return inRange.filter((r) => journals.has(r.je_no) && countsInTheBooks(r)).map((r) => ({ ...r }))
      .sort((x, y) => (typeof x.line_id === 'number' ? x.line_id - y.line_id : String(x.line_id).localeCompare(String(y.line_id))));
  } },
  acc_stock_value_as_of: { table: 'inventory_movements', answer: (moves, a) => {
    const at = new Map<string | null, number>();
    for (const r of moves) {
      if (String(r.company_id) !== String(a.p_company_id) || !movementCountsAsOf(r, String(a.p_date)) || isConsignmentLotSource(r.source_doc_type, r.source_doc_no)) continue;
      const wh = r.warehouse_id ?? null;
      at.set(wh, (at.get(wh) ?? 0) + signedCost(r));
    }
    return [...at].map(([warehouse_id, value_sen]) => ({ warehouse_id, value_sen }));
  } },
};

/** The bytes PostgREST would send for these rows under this select list. */
export function pgrestBodyBytes(rows: Row[], cols: string): number {
  return JSON.stringify(rows.map((r) => project(r, cols))).length;
}

export function fakeSb(
  tables: Record<string, Row[]>,
  missing: Record<string, string[]> = {},
  unique: FakeUniqueIndex[] = [],
  numericIdTables: string[] = [],
  /* POSTGREST'S OWN RESPONSE CEILING (`db-max-rows`), when a suite needs it.
     Null means "no ceiling", which is what every existing caller gets. A read
     that asks for more rows than this gets the ceiling and NO error — the
     silent truncation that `lib/paginate-all.ts` exists to defeat and that a
     fake without it cannot reproduce. The exact production number is UNKNOWN
     (docs/bugs/0447): pass whichever value the test is arguing about. */
  maxRows: number | null = null,
) {
  const reads: FakeRead[] = [];
  const from = (table: string) => {
    const mintId = (n: number): string | number => (numericIdTables.includes(table) ? n : `row-${n}`);
    tables[table] ??= [];
    const filters: Array<(r: Row) => boolean> = [];
    const sorts: Array<{ col: string; asc: boolean }> = [];
    let limitN: number | null = null;
    let pendingInsert: Row | null = null;
    let pendingRows: Row[] | null = null;
    let pendingUpdate: Row | null = null;
    let pendingDelete = false;
    let columnError: { code: string; message: string } | null = null;
    let updated: Row[] | null = null;
    let wantCount = false;
    let headOnly = false;
    let selectCalled = false;
    let selectCols = '';
    let lastInserted: Row | null = null;
    let rangeFrom: number | null = null;
    let rangeTo: number | null = null;
    const embeds: Array<{ alias: string; target: string; fk: string; inner: boolean }> = [];
    const source = (): Row[] => {
      if (embeds.length === 0) return tables[table];
      const out: Row[] = [];
      const byId = embeds.map((e) => new Map((tables[e.target] ?? []).map((t) => [t.id, t])));
      for (const r of tables[table]) {
        const row: Row = { ...r };
        embeds.forEach((e, i) => { row[e.alias] = byId[i]!.get(r[e.fk]) ?? null; });
        if (embeds.every((e) => !e.inner || row[e.alias] != null)) out.push(row);
      }
      return out;
    };
    const matched = () => {
      const rs = source().filter((r) => filters.every((f) => f(r)));
      for (const { col, asc } of [...sorts].reverse()) {
        rs.sort((a, b) => {
          const x = a[col];
          const y = b[col];
          if (x === y) return 0;
          if (x == null) return 1;
          if (y == null) return -1;
          const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
          return asc ? cmp : -cmp;
        });
      }
      return rs;
    };
    const rows = () => {
      const rs = matched();
      const windowed = rangeFrom != null ? rs.slice(rangeFrom, (rangeTo ?? rs.length - 1) + 1) : rs;
      const capped = limitN == null ? windowed : windowed.slice(0, limitN);
      return maxRows == null ? capped : capped.slice(0, maxRows);
    };
    const uniqueViolation = (payload: Row) => {
      for (const ix of unique) {
        if (ix.table !== table) continue;
        const value = payload[ix.column];
        if (value == null) continue;
        if (ix.covers && !ix.covers(payload)) continue;
        const clash = tables[table].some(
          (r) => r[ix.column] === value && (!ix.covers || ix.covers(r)),
        );
        if (clash) {
          return {
            code: '23505',
            message: `duplicate key value violates unique constraint "${ix.name ?? `${table}_${ix.column}_idx`}"`,
          };
        }
      }
      return null;
    };
    const settle = () => {
      if (columnError) return { data: null, error: columnError };
      if (headOnly) return { data: null, count: matched().length, error: null };
      if (pendingRows) {
        for (const row of pendingRows) {
          const violated = uniqueViolation(row);
          if (violated) return { data: null, error: violated };
        }
        const written = pendingRows.map((row, i) => ({ id: mintId(tables[table].length + i + 1), ...row }));
        tables[table].push(...written);
        lastInserted = written[0] ?? null;
        return { data: selectCalled ? written : null, error: null };
      }
      if (pendingInsert) {
        const violated = uniqueViolation(pendingInsert);
        if (violated) return { data: null, error: violated };
        const written = { id: mintId(tables[table].length + 1), ...pendingInsert };
        tables[table].push(written);
        lastInserted = written;
        return { data: null, error: null };
      }
      if (pendingDelete) {
        const doomedRows = rows();
        const doomed = new Set(doomedRows);
        tables[table] = tables[table].filter((r) => !doomed.has(r));
        /* DELETE … RETURNING: a chain that asks (.select().maybeSingle()) is
           handed what was removed, the way an update is — the payment DELETE
           reads the returned row to tell a version clash from a delete
           (docs/bugs/0927). The bare await keeps its null body. */
        updated = doomedRows;
        return { data: null, error: null };
      }
      if (pendingUpdate) {
        const touched = rows();
        for (const r of touched) Object.assign(r, pendingUpdate);
        updated = touched;
        return { data: null, error: null };
      }
      const read = rows();
      reads.push({
        table,
        cols: selectCols,
        rows: read.length,
        bytes: JSON.stringify(read.map((r) => project(r, selectCols))).length,
      });
      const body = read.map((r) => withArrowAliases(r, selectCols));
      return wantCount
        ? { data: body, count: matched().length, error: null }
        : { data: body, error: null };
    };
    const builder: any = {
      select(cols?: string, opts?: { count?: string; head?: boolean }) {
        const gone = (missing[table] ?? []).filter((c) => (cols ?? '').split(',').map((x) => x.trim()).includes(c));
        if (gone.length) columnError = { code: '42703', message: `column ${table}.${gone[0]} does not exist` };
        if (opts?.count) wantCount = true;
        if (opts?.head) headOnly = true;
        for (const [, alias, target, inner] of (cols ?? '').matchAll(/(\w+):(\w+)(?:!(\w+))?\(/g)) {
          const fk = EMBED_FK[`${table}>${target}`];
          if (fk) embeds.push({ alias: alias!, target: target!, fk, inner: inner === 'inner' });
        }
        selectCalled = true;
        selectCols = cols ?? '';
        return builder;
      },
      insert(payload: Row | Row[]) {
        if (Array.isArray(payload)) pendingRows = payload;
        else pendingInsert = payload;
        return builder;
      },
      upsert(payload: Row | Row[], opts?: { onConflict?: string }) {
        const rows = Array.isArray(payload) ? payload : [payload];
        const keys = String(opts?.onConflict ?? '').split(',').map((k) => k.trim()).filter(Boolean);
        const leftover: Row[] = [];
        for (const r of rows) {
          const hit = keys.length > 0
            ? tables[table].find((t) => keys.every((k) => String(t[k]) === String(r[k])))
            : undefined;
          if (hit) Object.assign(hit, r);
          else leftover.push(r);
        }
        if (leftover.length > 0) {
          if (Array.isArray(payload)) pendingRows = leftover;
          else pendingInsert = leftover[0]!;
        }
        return builder;
      },
      update(patch: Row) { pendingUpdate = patch; return builder; },
      delete() { pendingDelete = true; return builder; },
      eq(col: string, val: unknown) { filters.push((r) => String(pick(r, col)) === String(val)); return builder; },
      is(col: string, val: unknown) {
        filters.push((r) => (val === null ? (pick(r, col) ?? null) === null : pick(r, col) === val));
        return builder;
      },
      not(col: string, op: string, val: unknown) {
        if (op === 'in') {
          const vals = parsePgrestInList(String(val));
          filters.push((r) => !vals.includes(String(r[col])));
          return builder;
        }
        if (op === 'like') {
          const rx = new RegExp(`^${String(val).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`);
          filters.push((r) => r[col] != null && !rx.test(String(r[col])));
          return builder;
        }
        if (op !== 'is') throw new Error(`fake-postgrest: not(${op}) is not implemented`);
        filters.push((r) => !(val === null ? r[col] === null || r[col] === undefined : r[col] === val));
        return builder;
      },
      neq(col: string, val: unknown) { filters.push((r) => String(pick(r, col)) !== String(val)); return builder; },
      in(col: string, vals: unknown[]) { filters.push((r) => vals.map(String).includes(String(pick(r, col)))); return builder; },
      /* `.filter(col, 'in', '("a","b\\"c")')` — the ESCAPED in-list the shared
         readers now build, because supabase-js cannot serialise a value carrying
         a `"` (docs/bugs/0780). Parsed by the SAME function the app writes with:
         a second `split(',')` here would swallow the malformed list exactly the
         way the bug does, and report a clean run. Any other operator THROWS, for
         the reason `not()` above gives. */
      filter(col: string, op: string, val: unknown) {
        if (op === 'imatch') {
          const rx = new RegExp(String(val), 'i');
          filters.push((r) => r[col] != null && rx.test(String(r[col])));
          return builder;
        }
        if (op === 'gte' || op === 'lte') {
          filters.push((r) => r[col] != null && (op === 'gte' ? String(r[col]) >= String(val) : String(r[col]) <= String(val)));
          return builder;
        }
        if (op === 'cs') {
          const wanted = JSON.parse(String(val)) as Row[];
          filters.push((r) => Array.isArray(r[col]) && wanted.every((w) => (r[col] as Row[]).some((have) => Object.entries(w).every(([k, v]) => have[k] === v))));
          return builder;
        }
        if (op !== 'in') throw new Error(`fake-postgrest: filter(${op}) is not implemented`);
        const vals = parsePgrestInList(String(val));
        filters.push((r) => vals.includes(String(r[col])));
        return builder;
      },
      /* `lt` compares the way gte/lte below do — by the column's type, NULL
         matching nothing. It used to be numeric-only with a `?? 0` fold, so an
         ISO timestamp became NaN and every row silently dropped: a month window
         written as gte(first) + lt(next-first) — the only correct shape for a
         timestamptz — returned an empty report against this fake while the
         real database returned the rows (docs/bugs/0785). */
      gt(col: string, val: unknown) {
        filters.push((r) => r[col] != null && (typeof r[col] === 'number' ? Number(r[col]) > Number(val) : String(r[col]) > String(val)));
        return builder;
      },
      lt(col: string, val: unknown) {
        filters.push((r) => r[col] != null && (typeof r[col] === 'number' ? Number(r[col]) < Number(val) : String(r[col]) < String(val)));
        return builder;
      },
      gte(col: string, val: unknown) {
        filters.push((r) => r[col] != null && (typeof r[col] === 'number' ? Number(r[col]) >= Number(val) : String(r[col]) >= String(val)));
        return builder;
      },
      lte(col: string, val: unknown) {
        filters.push((r) => r[col] != null && (typeof r[col] === 'number' ? Number(r[col]) <= Number(val) : String(r[col]) <= String(val)));
        return builder;
      },
      like(col: string, pattern: string) {
        const rx = new RegExp(`^${String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`);
        filters.push((r) => rx.test(String(r[col] ?? '')));
        return builder;
      },
      ilike(col: string, pattern: string) {
        const rx = new RegExp(`^${String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`, 'i');
        filters.push((r) => rx.test(String(r[col] ?? '')));
        return builder;
      },
      or(expr: string) {
        const terms = orTerms(expr);
        filters.push((r) => terms.some((f) => f(r)));
        return builder;
      },
      order(col?: string, opts?: { ascending?: boolean }) {
        if (col) sorts.push({ col, asc: opts?.ascending !== false });
        return builder;
      },
      limit(n: number) { limitN = n; return builder; },
      range(from: number, to: number) { rangeFrom = from; rangeTo = to; return builder; },
      abortSignal() { return builder; },
      maybeSingle: async () => {
        const settled = settle();
        if (settled.error) return { data: null, error: settled.error };
        if (updated) return { data: updated[0] ?? null, error: null };
        return { data: lastInserted ?? withArrowAliases(rows()[0] ?? null, selectCols), error: null };
      },
      single: async () => {
        const settled = settle();
        if (settled.error) return { data: null, error: settled.error };
        const row = lastInserted ?? withArrowAliases(rows()[0] ?? null, selectCols);
        if (!row) {
          return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
        }
        return { data: row, error: null };
      },
      then(resolve: (v: unknown) => unknown) {
        return Promise.resolve(settle()).then((v) => resolve(pendingUpdate && updated && selectCalled && !(v as { error?: unknown }).error ? { data: updated, error: null } : v));
      },
    };
    return builder;
  };
  /* `.schema('public')` — a real supabase-js client returns a client scoped to
     that schema. The fakes model ONE table namespace, so it returns itself: a
     test's `tables` map is the whole database and has no schema dimension.
     Present because production code reaches ACROSS schemas: the SCM client is
     pinned to `scm` (db/supabase.ts), and the companies master lives in
     `public`, so `jePrefixForCompany` must say so explicitly. Without this the
     fake throws `sb.schema is not a function` and the test would be measuring
     the fake, not the code. See docs/bugs/0522. */
  const schemaCalls: string[] = [];
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const api: {
    from: (t: string) => any;
    tables: Record<string, Row[]>;
    reads: FakeRead[];
    schema: (s: string) => any;
    schemaCalls: string[];
    rpc: (fn: string, args?: Record<string, unknown>, options?: { get?: boolean }) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
    rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
    rpcHandlers: Record<string, (args: Record<string, unknown>) => unknown>;
  } = {
    from,
    tables,
    reads,
    schema: (s: string) => { schemaCalls.push(s); return api; },
    schemaCalls,
    rpcCalls,
    rpcHandlers: {},
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      rpcCalls.push({ fn, args });
      const given = fn in api.rpcHandlers ? api.rpcHandlers[fn] : undefined;
      const read = given ? undefined : READ_FUNCTIONS[fn];
      if (read && read.table in missing) return { data: null, error: { code: '42703', message: `column g.${missing[read.table]!.join(', ')} does not exist` } };
      const handler = given ?? (read && ((a: Record<string, unknown>) => read.answer(read.table in tables ? tables[read.table]! : [], a)));
      if (!handler) {
        return {
          data: null,
          error: { code: 'PGRST202', message: `Could not find the function public.${fn} in the schema cache` },
        };
      }
      try {
        return { data: handler(args) ?? null, error: null };
      } catch (e) {
        return { data: null, error: { message: String((e as Error)?.message ?? e) } };
      }
    },
  };
  return api as never as typeof api;
}

export function orTerms(expr: string): Array<(r: Row) => boolean> {
  const parts: string[] = [];
  let cur = '', depth = 0, quoted = false;
  for (let i = 0; i < String(expr).length; i += 1) {
    const ch = String(expr)[i]!;
    if (quoted && ch === '\\') { cur += ch + (String(expr)[i + 1] ?? ''); i += 1; continue; }
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '(' || ch === '{')) depth += 1;
    else if (!quoted && (ch === ')' || ch === '}')) depth -= 1;
    else if (!quoted && depth === 0 && ch === ',') { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts.map((t): ((r: Row) => boolean) => {
    if (t.startsWith('and(') && t.endsWith(')')) {
      const all = orTerms(t.slice(4, -1));
      return (r: Row) => all.every((f) => f(r));
    }
    if (t.startsWith('or(') && t.endsWith(')')) {
      const any = orTerms(t.slice(3, -1));
      return (r: Row) => any.some((f) => f(r));
    }
    const [col, op, ...rest] = t.split('.');
    const joined = rest.join('.');
    const val = op !== 'in' && joined.length >= 2 && joined.startsWith('"') && joined.endsWith('"')
      ? joined.slice(1, -1).replace(/\\(.)/g, '$1')
      : joined;
    if (op === 'imatch') {
      const rx = new RegExp(val, 'i');
      return (r: Row) => r[col!] != null && rx.test(String(r[col!]));
    }
    if (op === 'in') {
      const vals = parsePgrestInList(val);
      return (r: Row) => r[col!] != null && vals.includes(String(r[col!]));
    }
    if (op === 'ov') {
      const vals = val.replace(/^\{|\}$/g, '').split(',');
      return (r: Row) => Array.isArray(r[col!]) && (r[col!] as unknown[]).some((x) => vals.includes(String(x)));
    }
    if (op === 'cs') {
      const vals = val.replace(/^\{|\}$/g, '').split(',');
      return (r: Row) => Array.isArray(r[col!]) && vals.every((v) => (r[col!] as unknown[]).map(String).includes(v));
    }
    if (op === 'ilike') {
      const rx = new RegExp(`^${val.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[%*]/g, '.*')}$`, 'i');
      return (r: Row) => rx.test(String(r[col!] ?? ''));
    }
    if (op === 'eq') return (r: Row) => String(r[col!]) === val;
    if (op === 'neq') return (r: Row) => r[col!] != null && String(r[col!]) !== val;
    if (op === 'gte') return (r: Row) => r[col!] != null && String(r[col!]) >= val;
    if (op === 'lte') return (r: Row) => r[col!] != null && String(r[col!]) <= val;
    if (op === 'gt') return (r: Row) => r[col!] != null && String(r[col!]) > val;
    if (op === 'lt') return (r: Row) => r[col!] != null && String(r[col!]) < val;
    if (op === 'is' && (val === 'true' || val === 'false')) return (r: Row) => r[col!] === (val === 'true');
    if (op === 'is' && val === 'null') return (r: Row) => r[col!] === null || r[col!] === undefined;
    if (op === 'not' && val === 'is.null') return (r: Row) => r[col!] !== null && r[col!] !== undefined;
    throw new Error(`fake-postgrest: or(${t}) is not implemented`);
  });
}
