import type { CatalogRoute } from "./mcp-route-catalog";
import { inLine } from "./mcp-shown";
import { spaced } from "./mcp-safe-text";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const DECISION = /\/(approve|reject|review|check|approve-refund)$/;
const MAX_FIELDS = 60;
const MAX_ROWS = 100;
const MAX_VALUE = 1000;

/** Does this route decide on a record it is not given the content of, and has no review of its own? */
export const decidesRecord = (route: CatalogRoute): boolean => !route.review && route.path.includes("/:") && DECISION.test(route.path);

const CHANGES_BY_ITSELF = /(^|_)(age|days?|now|url|link|server_?time)($|_)|Url$|Days$|Age$/i;
const LINK = /^(https?:|data:|blob:)/i;

function steady(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(steady);
  if (!isObj(v)) return typeof v === "string" && LINK.test(v) ? "" : v;
  return Object.fromEntries(Object.keys(v).filter((k) => !CHANGES_BY_ITSELF.test(k)).sort().map((k) => [k, steady(v[k])]));
}

function decided(doc: unknown, id: string): Obj | null {
  if (!isObj(doc) && !Array.isArray(doc)) return null;
  const lists = Array.isArray(doc) ? [doc] : Object.values(doc).filter(Array.isArray);
  const holder = isObj(doc) ? [doc, ...Object.values(doc).filter(isObj)].some((o) => String(o.id ?? "") === id) : false;
  if (holder) return doc as Obj;
  for (const l of lists) {
    const row = l.filter(isObj).find((r) => String(r.id ?? "") === id);
    if (row) return row;
  }
  return isObj(doc) ? doc : null;
}

const ID_KEY = /(^|_)(id|uuid)$|Id$/;
const plain = (k: string, v: unknown): boolean => !ID_KEY.test(k) && v !== null && v !== undefined && v !== "" && typeof v !== "object" && !(typeof v === "string" && LINK.test(v));
const cell = (k: string, v: unknown): string => {
  const cut = typeof v === "string" && v.length > MAX_VALUE;
  return `${spaced(k)}: ${inLine(cut ? v.slice(0, MAX_VALUE) : v)}${cut ? " (cut: read the rest in the ERP)" : ""}`;
};

function rowsOf(label: string, rows: unknown[]): string[] {
  if (!rows.length) return [`${label}: none`];
  const shown = rows.slice(0, MAX_ROWS).map((r) => `| ${isObj(r) ? Object.entries(r).filter(([k, v]) => plain(k, v)).map(([k, v]) => cell(k, v)).join("; ") || "(no plain fields)" : inLine(r)}`);
  return [`${label}: ${rows.length} row${rows.length === 1 ? "" : "s"}`, ...shown, ...(rows.length > MAX_ROWS ? [`| and ${rows.length - MAX_ROWS} more: read them in the ERP before you approve`] : [])];
}

function linesOf(record: Obj): string[] {
  const own = Object.entries(record).filter(([k, v]) => plain(k, v));
  const out = own.slice(0, MAX_FIELDS).map(([k, v]) => cell(k, v));
  if (own.length > MAX_FIELDS) out.push(`and ${own.length - MAX_FIELDS} more fields: read them in the ERP before you approve`);
  for (const [k, v] of Object.entries(record)) {
    if (Array.isArray(v)) out.push(...rowsOf(spaced(k), v));
    else if (isObj(v)) out.push(...Object.entries(v).filter(([kk, x]) => plain(kk, x)).slice(0, MAX_FIELDS).map(([kk, x]) => cell(kk, x)));
  }
  return out;
}

const hex = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** What an approve or reject is about to decide on, as read from the ERP, and the pin its Approve click compares. */
export async function decisionCard(doc: unknown, id: string): Promise<{ lines: string[]; pin: string } | null> {
  const record = decided(doc, id);
  if (!record) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(steady(record))));
  return { lines: ["What you decide on, as the ERP holds it now:", ...linesOf(record)], pin: hex(digest) };
}
