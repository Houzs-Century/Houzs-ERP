export type Row = Record<string, any>;
export type Tables = Record<string, Row[]>;
export type FailWhen = (table: string, cols: string) => boolean;
export const READ_FAILED = { message: 'canceling statement due to statement timeout' };

class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'insert' | 'delete' = 'select';
  private cols = '';
  private patch: Row = {};
  private inserted: Row[] = [];
  private window: [number, number] | null = null;
  constructor(private table: string, private rows: Row[], private failWhen: FailWhen) {}
  select(cols = '*') { if (this.op === 'select') this.cols = cols; return this; }
  insert(v: Row | Row[]) { this.op = 'insert'; this.inserted = Array.isArray(v) ? v : [v]; return this; }
  upsert(v: Row | Row[]) { return this.insert(v); }
  update(v: Row) { this.op = 'update'; this.patch = v; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) === String(val)); return this; }
  neq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) !== String(val)); return this; }
  in(col: string, vals: unknown[]) {
    if (!col.includes('.')) { const s = new Set(vals.map(String)); this.preds.push((r) => s.has(String(r[col]))); }
    return this;
  }
  is(col: string, val: unknown) { this.preds.push((r) => (val === null ? r[col] == null : r[col] === val)); return this; }
  range(from: number, to: number) { this.window = [from, to]; return this; }
  order() { return this; } limit() { return this; } filter() { return this; }
  gt() { return this; } gte() { return this; } lt() { return this; } lte() { return this; }
  not() { return this; } like() { return this; } ilike() { return this; } or() { return this; }
  /** Only the columns asked for, as PostgREST answers; an embed or `*` returns the row whole. */
  private project(r: Row): Row {
    if (this.cols.includes('*') || this.cols.includes('(')) return { ...r };
    return Object.fromEntries(this.cols.split(',').map((c) => c.trim()).filter((c) => c in r).map((c) => [c, r[c]]));
  }
  private run(): { data: Row[] | null; error: { message: string } | null } {
    if (this.op === 'select' && this.failWhen(this.table, this.cols)) return { data: null, error: READ_FAILED };
    if (this.op === 'insert') { this.rows.push(...this.inserted); return { data: this.inserted, error: null }; }
    let hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.patch);
    if (this.op === 'delete') for (const r of hit) this.rows.splice(this.rows.indexOf(r), 1);
    if (this.window) hit = hit.slice(this.window[0], this.window[1] + 1);
    return { data: this.op === 'select' ? hit.map((r) => this.project(r)) : hit, error: null };
  }
  async maybeSingle() { const r = this.run(); return { data: r.data?.[0] ?? null, error: r.error }; }
  async single() { return this.maybeSingle(); }
  then(ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) {
    const r = this.run();
    return Promise.resolve({ ...r, count: r.data?.length ?? null }).then(ok, bad);
  }
}

export function fakeScm(tables: Tables, failWhen: FailWhen) {
  const rpcCalls: Array<{ fn: string; args: Row }> = [];
  const sb = {
    from: (t: string) => new FakeQuery(t, (tables[t] ||= []), failWhen),
    schema() { return sb; },
    rpc: async (fn: string, args: Row) => { rpcCalls.push({ fn, args }); return { data: null, error: null }; },
  };
  return { sb, rpcCalls };
}
