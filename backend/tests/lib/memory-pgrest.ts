export type Row = Record<string, any>;

/** In-memory PostgREST for the order-line handlers: equality filters, jsonb `->>`
 *  included, and writes that land in `tables`. Range and text filters let every row by. */
class Query {
  private tests: Array<(row: Row) => boolean> = [];
  private patch: Row | null = null;
  private added: Row[] | null = null;
  private removes = false;
  constructor(private rows: Row[], private table: string) {}
  private where(test: (row: Row) => boolean) { this.tests.push(test); return this; }
  select() { return this; }
  order() { return this; }
  limit() { return this; }
  range() { return this; }
  lt() { return this; }
  lte() { return this; }
  gt() { return this; }
  gte() { return this; }
  like() { return this; }
  ilike() { return this; }
  contains() { return this; }
  or() { return this; }
  not() { return this; }
  eq(col: string, value: unknown) { return this.where((r) => String(r[col]) === String(value)); }
  neq(col: string, value: unknown) { return this.where((r) => String(r[col]) !== String(value)); }
  is(col: string, value: unknown) { return this.where((r) => (r[col] ?? null) === value); }
  in(col: string, values: unknown[]) { return this.where((r) => values.map(String).includes(String(r[col]))); }
  filter(col: string, _op: string, value: unknown) {
    const [json, key] = col.split('->>');
    return this.where((r) => String(r[json!]?.[key!] ?? '') === String(value));
  }
  update(patch: Row) { this.patch = patch; return this; }
  delete() { this.removes = true; return this; }
  insert(rows: Row | Row[]) { this.added = [rows].flat().map((r, i) => ({ id: `${this.table}-${this.rows.length + i + 1}`, ...r })); return this; }
  upsert(rows: Row | Row[]) { return this.insert(rows); }
  private run(): Row[] {
    const hit = this.added ?? this.rows.filter((r) => this.tests.every((t) => t(r)));
    if (this.added) this.rows.push(...this.added);
    if (this.patch) for (const r of hit) Object.assign(r, this.patch);
    if (this.removes) for (const r of hit) this.rows.splice(this.rows.indexOf(r), 1);
    return structuredClone(hit);
  }
  maybeSingle() { return Promise.resolve({ data: this.run()[0] ?? null, error: null }); }
  single() { return this.maybeSingle(); }
  then(ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) {
    const data = this.run();
    return Promise.resolve({ data, error: null, count: data.length }).then(ok, no);
  }
}

export function memoryPgrest(tables: Record<string, Row[]>, rpc: Record<string, (args: Row) => unknown> = {}) {
  const sb = {
    from: (table: string) => new Query(tables[table] ??= [], table),
    rpc: async (fn: string, args: Row = {}) => ({ data: rpc[fn]?.(args) ?? null, error: null }),
    schema: () => sb,
  };
  return sb;
}
