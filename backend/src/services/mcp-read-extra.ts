import type { DocRead } from "./mcp-get-document";
import { MAX_TEXT_CHARS } from "./mcp-get-document";

type Obj = Record<string, unknown>;
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const COMPANY = { type: "string", enum: ["HOUZS", "2990"], description: "Which company's data (default HOUZS)" };
const DATE = { type: "string", description: "YYYY-MM-DD" };

type Section = { key: string; path: string; query: (a: Obj, today: string) => Obj };

const monthStart = (today: string): string => `${today.slice(0, 8)}01`;
const s = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const day = (v: unknown, fallback: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(s(v)) ? s(v) : fallback);

/**
 * Quick read tools added with the write catalog (owner 2026-12-13). Each section is one ERP read as the
 * person (their permission, company scope and money strip); a section they may not read is listed under
 * notAvailable and the rest still answers. Houzs has no expense-claims module, so HR is leave only.
 */
const READ_SECTIONS: Record<string, Section[]> = {
  projects_overview: [
    { key: "summary", path: "/api/projects/summary", query: () => ({}) },
    { key: "projects", path: "/api/projects", query: (a) => ({ search: s(a.search) || undefined, per_page: 50 }) },
    { key: "exhibitionVenues", path: "/api/projects/venues", query: () => ({}) },
  ],
  fleet_summary: [
    { key: "fleet", path: "/api/fleet-maintenance/dashboard", query: () => ({}) },
    { key: "lastMileTrips", path: "/api/scm/trips", query: (a, t) => ({ from: day(a.date, t), to: day(a.date, t) }) },
  ],
  accounting_pnl: [{ key: "profitAndLoss", path: "/api/scm/accounting/reports/pnl", query: (a, t) => ({ from: day(a.from, monthStart(t)), to: day(a.to, t) }) }],
  hr_leave: [{ key: "leave", path: "/api/attendance/leave", query: () => ({}) }],
};

export const READ_EXTRA_TOOLS = [
  { name: "projects_overview", title: "Projects and exhibitions", description: "Projects (events / exhibitions / roadshows) summary, the project list (optional search) and the exhibition venues, as the person sees them on Projects.", inputSchema: { type: "object", properties: { search: { type: "string" }, company: COMPANY }, additionalProperties: false }, annotations: readOnly },
  { name: "fleet_summary", title: "Fleet and last mile", description: "Fleet maintenance dashboard (lorries, work orders, due services) and the day's last-mile trips (default today).", inputSchema: { type: "object", properties: { date: DATE, company: COMPANY }, additionalProperties: false }, annotations: readOnly },
  { name: "accounting_pnl", title: "Profit and loss", description: "The accounting Profit & Loss report for a date range (default month to date). Finance only.", inputSchema: { type: "object", properties: { from: DATE, to: DATE, company: COMPANY }, additionalProperties: false }, annotations: readOnly },
  { name: "hr_leave", title: "Leave requests", description: "Leave requests: pending and recently decided, as on HR > Leave. Houzs has no expense-claims module.", inputSchema: { type: "object", properties: { company: COMPANY }, additionalProperties: false }, annotations: readOnly },
] as const;

export const isReadExtraTool = (name: string): boolean => Object.prototype.hasOwnProperty.call(READ_SECTIONS, name);

/** Run one quick read tool: every section read as the person; refusals become notAvailable lines. */
export async function runReadExtra(read: (path: string, query: Obj) => Promise<DocRead>, name: string, args: Obj, today: string): Promise<{ text: string; isError: boolean; status: number; note: string; target: string }> {
  const sections = READ_SECTIONS[name];
  const out: Obj = {};
  const notAvailable: string[] = [];
  const results = await Promise.all(sections.map((sec) => read(sec.path, Object.fromEntries(Object.entries(sec.query(args, today)).filter(([, v]) => v !== undefined)))));
  sections.forEach((sec, i) => {
    const r = results[i];
    if (r.ok) out[sec.key] = r.value;
    else notAvailable.push(`${sec.key}: ${r.status === 401 || r.status === 403 ? "not available to your role" : r.message}`);
  });
  if (notAvailable.length === sections.length) return { text: `Not available: ${notAvailable.join("; ")}`, isError: true, status: results[0]?.status ?? 403, note: "no access", target: name };
  if (notAvailable.length) out.notAvailable = notAvailable;
  const text = JSON.stringify(out);
  return { text: text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n[cut at ${MAX_TEXT_CHARS} characters; use erp_get with fields for the rest]` : text, isError: false, status: 200, note: notAvailable.length ? `partial ${notAvailable.length}` : "", target: name };
}
