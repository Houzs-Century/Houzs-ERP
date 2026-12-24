import type { DocRead } from "./mcp-get-document";

type Obj = Record<string, unknown>;
type Read = (path: string, company: string | null) => Promise<DocRead>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Record id -> the name a person knows it by, for display only: the stored change keeps the id. */
export type Names = Record<string, string>;

type Kind = { what: string; key: RegExp; list: string; rows: string; name: string; code: string; wider?: string };

const KINDS: readonly Kind[] = [
  { what: "driver", key: /^(usual)?driver[12]?Id$/i, list: "/api/scm/drivers?active=false", rows: "drivers", name: "name", code: "driver_code" },
  { what: "helper", key: /^(usual)?helper[12]?Id$/i, list: "/api/scm/helpers?active=false", rows: "helpers", name: "name", code: "helper_code" },
  { what: "lorry", key: /^(to|carrier)?lorryId$/i, list: "/api/scm/lorries?active=false", rows: "lorries", name: "plate", code: "" },
  { what: "salesperson", key: /^(salespersonId|assigneeStaffIds?|fromStaffId|toStaffId)$/, list: "/api/scm/staff", rows: "staff", name: "name", code: "staff_code", wider: "/api/scm/staff/by-ids?ids=" },
];

const kindOf = (key: string): Kind | undefined => KINDS.find((k) => k.key.test(key));

/** Is this body field a driver, helper, lorry or staff member, sent as an id (or a list of ids)? */
export const isPersonKey = (key: string): boolean => !!kindOf(key);

const either = (row: Obj, key: string): unknown => row[key] ?? row[key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())];

const labelOf = (k: Kind, row: Obj): string => {
  const name = text(either(row, k.name));
  const code = k.code ? text(either(row, k.code)) : "";
  return `${name}${code ? ` (${code})` : ""}${either(row, "active") === false ? ", no longer active" : ""}`;
};

const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).map(text).filter(Boolean);

const memo = new WeakMap<Read, Map<string, Promise<DocRead>>>();
/** One read of a list per tool call: every row of a bulk change shares it. */
function once(read: Read, path: string, company: string | null): Promise<DocRead> {
  const mine = memo.get(read) ?? new Map<string, Promise<DocRead>>();
  memo.set(read, mine);
  const key = `${company ?? ""} ${path}`;
  const asked = mine.get(key) ?? read(path, company);
  mine.set(key, asked);
  return asked;
}

const rowIn = (k: Kind, r: DocRead, id: string): Obj | undefined => {
  const rows = r.ok ? obj(r.value)[k.rows] : null;
  return Array.isArray(rows) ? rows.map(obj).find((x) => text(x.id) === id) : undefined;
};

/**
 * The names behind the driver, helper, lorry and staff ids of a change, each from the list the ERP shows this person
 * in this company. A new id nobody has is refused. A staff member outside this company's list is allowed, as the ERP
 * allows it, and the card says so: an order keeps the salesperson it has, and a leaver's orders can be handed over.
 */
export async function namePeople(read: Read, body: Obj, was: (key: string) => unknown, company: string | null): Promise<{ ok: true; names: Names; notes: string[] } | { ok: false; why: string }> {
  const names: Names = {};
  const notes: string[] = [];
  for (const key of Object.keys(body)) {
    const kind = kindOf(key);
    if (!kind) continue;
    const next = idsOf(body[key]);
    const now = idsOf(was(key));
    if (!next.length && !now.length) continue;
    const list = await once(read, kind.list, company);
    if (!list.ok || !Array.isArray(obj(list.value)[kind.rows])) {
      notes.push(`${key}: the ${kind.what} list could not be read as you, so only the id is shown. Check who it is in the ERP before you approve.`);
      continue;
    }
    for (const id of new Set([...next, ...now])) {
      const listed = rowIn(kind, list, id);
      const wide = listed || !kind.wider ? null : await once(read, `${kind.wider}${encodeURIComponent(id)}`, company);
      const row = listed ?? (wide ? rowIn(kind, wide, id) : undefined);
      const label = row ? labelOf(kind, row) : "";
      if (label) names[id] = label;
      const isNew = next.includes(id) && !now.includes(id);
      if (isNew && !row && (!wide || wide.ok)) return { ok: false, why: `${key} is not a ${kind.what} in the ERP's list for this company. Look the ${kind.what} up by name and use that id` };
      if (!label) notes.push(`${key}: ${isNew ? "the new" : "the current"} ${kind.what} could not be named, so the id is shown. Check who it is in the ERP before you approve.`);
      else if (isNew && !listed && key !== "fromStaffId") notes.push(`${key}: ${label} is not on this company's staff list. Check it is the right person before you approve.`);
    }
  }
  return { ok: true, names, notes };
}

/** A value of a person field in words: each id it holds by name, the rest as given. */
export function inNames(names: Names, v: unknown): unknown {
  const one = (x: unknown): unknown => (typeof x === "string" && Object.prototype.hasOwnProperty.call(names, x.trim()) ? names[x.trim()] : x);
  return Array.isArray(v) && v.length && v.some((x) => one(x) !== x) ? v.map((x) => String(one(x))).join(", ") : one(v);
}
