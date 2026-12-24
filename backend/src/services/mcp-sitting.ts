import { bulkProgress, rowNotKnown, saysNotKnown, type BulkRowResult } from "./mcp-bulk-store";

type Obj = Record<string, unknown>;
const isPlain = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const PART = /^\/api\/scm\/delivery-planning\/so\/([^/]+)\/(schedule|fields)$/;

/** Which order a stored write is on, and whether it is that order's delivery date or its message status. */
export function sittingPart(row: Obj): { order: string; part: "date" | "status" } | null {
  const m = PART.exec(str(row.path));
  return m ? { order: decodeURIComponent(m[1]), part: m[2] === "schedule" ? "date" : "status" } : null;
}

/** True for one card holding a scheduler's sitting: up to two writes per order, shown and counted order by order (owner 2026-12-25). */
export const isSittingPayload = (p: Obj): boolean => p.bulk === true && p.sitting === true;

const rowsOf = (p: Obj): Obj[] => (Array.isArray(p.rows) ? p.rows.filter(isPlain) : []);

/** The place of the delivery-date write the write at `i` waits for, or -1 when it waits for none. */
export function dateWriteBefore(stored: readonly Obj[], i: number): number {
  const me = sittingPart(stored[i]);
  if (me?.part !== "status") return -1;
  return stored.findIndex((r) => {
    const other = sittingPart(r);
    return other?.part === "date" && other.order === me.order;
  });
}

export const DATE_DID_NOT_MOVE = "Not done: the delivery date did not go through, so the message status was left as it was.";
export const DATE_NOT_KNOWN = "Not done: it is not known whether the delivery date went through, so the message status was left as it was.";

/** Why a status whose date write ended as `r` does not run. */
export const dateStop = (r: BulkRowResult | undefined): string => (r?.state === "ran" && !saysNotKnown(r.text) ? DATE_DID_NOT_MOVE : DATE_NOT_KNOWN);

export type OrderChange = { before: string; after: string };
export type OrderState = "waiting" | "done" | "part" | "failed" | "check";
/** One order of a sitting, as the card shows it before Approve and after. */
export type SittingOrder = { order: string; customer: string; date?: OrderChange; customerDate?: string; status?: OrderChange; state: OrderState; text: string };

const fingerprinted = (row: Obj, key: string): string => {
  const raw = isPlain(row.fingerprint) ? row.fingerprint[key] : undefined;
  if (typeof raw !== "string") return "";
  try {
    return str(JSON.parse(raw));
  } catch {
    return "";
  }
};

const reason = (t: string): string => {
  const why = t.replace(/^Not done[:.]? ?/, "").replace(/^the record changed since this was proposed \([^)]*\)\. .*$/, "someone changed this order after the card was made. Look at it, then ask the AI again.");
  return why.charAt(0).toUpperCase() + why.slice(1);
};
const WARNED = /^Done, but /;

function partText(part: "date" | "status", r: BulkRowResult | undefined): string {
  const name = part === "date" ? "Delivery date" : "Message status";
  if (!r) return `${name}: not run yet.`;
  if (r.state === "uncertain") return `${name}: started, but no answer came back. Check this order in the ERP.`;
  if (saysNotKnown(r.text)) return `${name}: ${r.text.replace(/^Not known: /, "not known, ")}`;
  if (!r.ok) return `${name}: not changed. ${reason(r.text)}`;
  const extra = WARNED.test(r.text) ? ` ${r.text.replace(WARNED, "But ")}` : "";
  return `${name}: changed.${extra}`;
}

/** Every order of the sitting with its before -> after and, once it ran, what went through and what did not. */
export function sittingOrders(payload: Obj, saved: readonly BulkRowResult[]): SittingOrder[] {
  const by = new Map(saved.map((r) => [r.row, r]));
  const orders = new Map<string, { line: SittingOrder; parts: { part: "date" | "status"; got: BulkRowResult | undefined }[] }>();
  rowsOf(payload).forEach((row, i) => {
    const at = sittingPart(row);
    if (!at) return;
    const about = isPlain(row.about) ? row.about : {};
    const entry = orders.get(at.order) ?? { line: { order: at.order, customer: str(about.customer), state: "waiting", text: "" }, parts: [] };
    const key = at.part === "date" ? "scheduleDate" : "deliveryMessageStatus";
    const change = { before: fingerprinted(row, key), after: isPlain(row.body) ? str(row.body[key]) : "" };
    if (at.part === "date") {
      entry.line.date = { before: change.before.slice(0, 10), after: change.after };
      if (!change.before && str(about.customerDate)) entry.line.customerDate = str(about.customerDate);
    } else entry.line.status = change;
    entry.parts.push({ part: at.part, got: by.get(i + 1) });
    orders.set(at.order, entry);
  });
  return [...orders.values()].map(({ line, parts }) => {
    if (parts.every((p) => !p.got)) return line;
    const ok = parts.filter((p) => p.got?.state === "ran" && p.got.ok).length;
    const unsure = parts.some((p) => p.got?.state === "uncertain" || (p.got?.ok && WARNED.test(p.got.text)) || saysNotKnown(p.got?.text ?? ""));
    const state: OrderState = unsure ? "check" : ok === parts.length ? "done" : ok ? "part" : parts.some((p) => !p.got) ? "waiting" : "failed";
    return { ...line, state, text: parts.map((p) => partText(p.part, p.got)).join(" ") };
  });
}

/** What a sitting came to: how many orders went through whole, and every order that did not, by its number. */
export function sittingOutcome(payload: Obj, saved: readonly BulkRowResult[]): { text: string; done: number; total: number; wrote: number; status: number } {
  const orders = sittingOrders(payload, saved);
  const done = orders.filter((o) => o.state === "done").length;
  const wrote = bulkProgress(rowsOf(payload).length, saved).done.length;
  const rest = orders.filter((o) => o.state !== "done");
  const text = [
    `${done === orders.length ? "Done" : wrote ? "Partly done" : saved.some(rowNotKnown) ? "Not known" : "Not done"}: ${done} of ${orders.length} orders changed in full.`,
    ...rest.map((o) => `${o.order}: ${o.text || "not run yet."}`),
    "Each change is logged in the change history under your name, via the AI connector.",
  ].join("\n");
  const failed = saved.find((r) => !r.ok);
  return { text, done, total: orders.length, wrote, status: done === orders.length ? 200 : wrote ? 207 : failed?.status || 409 };
}
