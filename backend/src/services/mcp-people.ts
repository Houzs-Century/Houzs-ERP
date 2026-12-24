import type { DocRead } from "./mcp-get-document";

type Obj = Record<string, unknown>;
type Read = (path: string, company: string | null) => Promise<DocRead>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Record id -> the name a person knows it by, for display only: the stored change keeps the id. */
export type Names = Record<string, string>;

type Kind = { what: string; key: RegExp; list: string; rows: string; name: string; code: string };

const KINDS: readonly Kind[] = [
  { what: "driver", key: /^(usual)?driver[12]?Id$/i, list: "/api/scm/drivers?active=false", rows: "drivers", name: "name", code: "driver_code" },
  { what: "helper", key: /^(usual)?helper[12]?Id$/i, list: "/api/scm/helpers?active=false", rows: "helpers", name: "name", code: "helper_code" },
  { what: "lorry", key: /^(to|carrier)?lorryId$/i, list: "/api/scm/lorries?active=false", rows: "lorries", name: "plate", code: "" },
  { what: "salesperson", key: /^(salespersonId|assigneeStaffId|fromStaffId|toStaffId)$/, list: "/api/scm/staff", rows: "staff", name: "name", code: "staff_code" },
];

const kindOf = (key: string): Kind | undefined => KINDS.find((k) => k.key.test(key));

/** Is this body field a driver, helper, lorry or salesperson, sent as an id? */
export const isPersonKey = (key: string): boolean => !!kindOf(key);

const either = (row: Obj, key: string): unknown => row[key] ?? row[key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())];

const labelOf = (k: Kind, row: Obj): string => {
  const name = text(either(row, k.name));
  const code = k.code ? text(either(row, k.code)) : "";
  return `${name}${code ? ` (${code})` : ""}${either(row, "active") === false ? ", no longer active" : ""}`;
};

/**
 * The names behind the driver, helper, lorry and salesperson ids of a change, each from the list the ERP shows this
 * person in this company. A new id that is not on that list is refused; one the person's lists cannot name is said so.
 */
export async function namePeople(read: Read, body: Obj, was: (key: string) => unknown, company: string | null): Promise<{ ok: true; names: Names; notes: string[] } | { ok: false; why: string }> {
  const names: Names = {};
  const notes: string[] = [];
  const lists = new Map<string, Promise<DocRead>>();
  for (const key of Object.keys(body)) {
    const kind = kindOf(key);
    const next = text(body[key]);
    const now = kind ? text(was(key)) : "";
    if (!kind || (!next && !now)) continue;
    const asked = lists.get(kind.list) ?? read(kind.list, company);
    lists.set(kind.list, asked);
    const r = await asked;
    const rows = r.ok ? obj(r.value)[kind.rows] : null;
    if (!Array.isArray(rows)) {
      notes.push(`${key}: the ${kind.what} list could not be read as you, so only the id is shown. Check who it is in the ERP before you approve.`);
      continue;
    }
    const find = (id: string): Obj | undefined => rows.map(obj).find((x) => text(x.id) === id);
    const chosen = next ? find(next) : undefined;
    if (next && !chosen) return { ok: false, why: `${key} is not a ${kind.what} in the ERP's list for this company. Look the ${kind.what} up by name and use that id` };
    for (const [id, row] of [[next, chosen], [now, now ? find(now) : undefined]] as const) {
      const label = row ? labelOf(kind, row) : "";
      if (label) names[id] = label;
    }
  }
  return { ok: true, names, notes };
}
