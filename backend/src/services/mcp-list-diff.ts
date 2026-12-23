type Obj = Record<string, unknown>;

/** One difference inside a field: `field` is the path a person reads, before / after the raw values. */
export type ListChange = { field: string; before: unknown; after: unknown };

/** How a list in the body lines up with the one on the record: body field -> record field, and whether the ERP only adds rows. */
export type ListRule = { match?: Record<string, string>; addOnly?: boolean };

/** What parts of a path are joined with; `fieldParts` splits on it. */
export const PATH_JOIN = " > ";
const MAX_DEPTH = 12;
/** A row that is on one side only, as the approval shows it. */
export const NO_ROW = "(none)";
export const ROW_GONE = "(removed)";

const isPlain = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const snake = (k: string): string => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (k: string): string => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

const keyIn = (o: Obj, key: string): string | null => [key, snake(key), camel(key)].find((k) => Object.prototype.hasOwnProperty.call(o, k)) ?? null;
const pick = (o: Obj, key: string): unknown => {
  const k = keyIn(o, key);
  return k === null ? undefined : o[k];
};

const NUMERIC = /^-?\d+(\.\d+)?$/;

/** Equal as the ERP stores it: "10.00" is 10, missing is empty, and an object is compared on the keys the change sends. */
export function sameStored(before: unknown, after: unknown): boolean {
  if (Array.isArray(before) && Array.isArray(after)) return before.length === after.length && after.every((x, i) => sameStored(before[i], x));
  if (isPlain(before) && isPlain(after)) return Object.keys(after).every((k) => sameStored(pick(before, k), after[k]));
  if ((before ?? null) === (after ?? null)) return true;
  if (typeof before !== typeof after && NUMERIC.test(text(before)) && NUMERIC.test(text(after))) return Number(text(before)) === Number(text(after));
  return false;
}

const KEYS = ["id", "code", "itemCode", "productCode", "materialCode", "accountCode", "key", "name"];
const NAMES = ["itemCode", "productCode", "materialCode", "code", "accountCode", "name", "description", "lineNo", "id"];
const nameOf = (r: Obj, i: number): string => NAMES.map((k) => text(pick(r, k))).find(Boolean) ?? `line ${i + 1}`;

function rowFinder(was: Obj[], now: Obj[], match?: Record<string, string>): (r: Obj, i: number) => number {
  const uses = match ? Object.entries(match) : null;
  if (uses?.length) {
    const taken = new Set<number>();
    return (r) => {
      const at = was.findIndex((x, i) => !taken.has(i) && uses.every(([b, f]) => text(pick(r, b)).toUpperCase() === text(pick(x, f)).toUpperCase()));
      if (at >= 0) taken.add(at);
      return at;
    };
  }
  const unique = (rows: Obj[], k: string): boolean => rows.every((r) => text(pick(r, k))) && new Set(rows.map((r) => text(pick(r, k)))).size === rows.length;
  const key = KEYS.find((k) => unique(was, k) && unique(now, k));
  return (r, i) => (key ? was.findIndex((x) => text(pick(x, key)) === text(pick(r, key))) : i < was.length ? i : -1);
}

/**
 * What changed inside one field, one entry per value (Hookka #1830, #1840), instead of two walls of JSON: a value
 * that moved, a row added or taken out, a changed order, and the record's own fields the change does not send.
 * null = neither side is a list of rows or a table, so the field itself is shown.
 */
export function listChanges(label: string, before: unknown, after: unknown, rule: ListRule = {}): ListChange[] | null {
  const rows = (v: unknown): v is Obj[] => Array.isArray(v) && v.every(isPlain);
  const lists = rows(before) && rows(after) && before.length + after.length > 0;
  if (!lists && !(isPlain(before) && isPlain(after))) return null;
  const out: ListChange[] = [];
  const notSent = new Set<string>();
  const walk = (b: unknown, a: unknown, path: string, depth: number, top: boolean): void => {
    if (depth < MAX_DEPTH && rows(b) && rows(a) && b.length + a.length > 0) {
      const at = rowFinder(b, a, top ? rule.match : undefined);
      const found = a.map(at);
      a.forEach((r, i) => {
        const here = `${path}${PATH_JOIN}${nameOf(r, i)}`;
        if (found[i] < 0) out.push({ field: here, before: NO_ROW, after: r });
        else walk(b[found[i]], r, here, depth + 1, false);
      });
      if (top && rule.addOnly) return;
      b.forEach((r, i) => {
        if (!found.includes(i)) out.push({ field: `${path}${PATH_JOIN}${nameOf(r, i)}`, before: r, after: ROW_GONE });
      });
      const order = found.filter((i) => i >= 0);
      if (order.some((x, i) => i > 0 && x < order[i - 1])) out.push({ field: `${path}${PATH_JOIN}order of the lines`, before: "as now", after: "changed" });
      return;
    }
    if (depth < MAX_DEPTH && isPlain(b) && isPlain(a)) {
      for (const k of Object.keys(a)) walk(pick(b, k), a[k], `${path}${PATH_JOIN}${k}`, depth + 1, false);
      for (const k of Object.keys(b)) if (keyIn(a, k) === null && b[k] !== null && b[k] !== "" && b[k] !== undefined) notSent.add(k);
      return;
    }
    if (!sameStored(b, a)) out.push({ field: path, before: b, after: a });
  };
  walk(before, after, label, 0, true);
  if (notSent.size) out.push({ field: `${label}${PATH_JOIN}not sent by this change`, before: [...notSent].sort().join(", "), after: "(left to the ERP)" });
  if (!out.length) out.push({ field: label, before: "as now", after: "no change" });
  return out;
}

/** The parts of a path as shown, each checked on its own by the rules that hide a field from a viewer. */
export const fieldParts = (field: string): string[] => field.split(PATH_JOIN);
