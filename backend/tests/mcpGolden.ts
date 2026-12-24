import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { redactMoney } from "../src/services/mcp-access";
import { metricDefinition, withMetricsResult } from "../src/services/mcp-metrics";
import { deliverySummaryReads, myToday, salesSummaryReads } from "../src/services/mcp-quick";
import { resolveSummaryWindow } from "../src/services/mcp-period";
import { runRound3Tool, type R3Ctx, type R3Read } from "../src/services/mcp-round3";

type Obj = Record<string, unknown>;
type Variant = { when?: Obj; body: unknown };
type Route = { body?: unknown; variants?: Variant[]; list?: string; rows?: Obj[]; filters?: Record<string, string | string[]> };
type Principal = { label: string; deny: string[]; money: "all" | "none" };
export type Seed = { now: string; principals: Record<string, Principal>; routes: Record<string, Route> };
export type Check = { path: string; equals?: unknown; contains?: string; absent?: true };
export type Case = { id: string; principal: string; tool: string; args: Obj; question: string; expect: Check[]; error?: true; note?: string };
export type Baseline = { score: number; total: number; note?: string };

const golden = resolve(__dirname, "../mcp/golden");
export const SEED: Seed = JSON.parse(readFileSync(resolve(golden, "seed.json"), "utf8"));
export const BASELINE: Baseline = JSON.parse(readFileSync(resolve(golden, "baseline.json"), "utf8"));
export const CASES: Case[] = readFileSync(resolve(golden, "cases.jsonl"), "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as Case);
export const SEED_NOW = Date.parse(SEED.now);

const ok = (value: unknown, path: string): R3Read => ({ ok: true, status: 200, value, removed: [], target: path });
const denied = (path: string): R3Read => ({ ok: false, status: 403, message: "You don't have access to this.", note: "no access", target: path });
const NONE = { finance: false, productCost: false, pay: false, priceRules: false };

const matches = (when: Obj, q: Obj): boolean => Object.entries(when).every(([k, v]) => String(q[k] ?? "") === String(v));

function filterRows(route: Route, q: Obj): Obj[] {
  let rows = route.rows ?? [];
  for (const [key, field] of Object.entries(route.filters ?? {})) {
    const want = q[key];
    if (want === undefined || want === null || want === "") continue;
    const w = String(want).toLowerCase();
    if (key === "from") rows = rows.filter((r) => String(r[field as string] ?? "") >= String(want));
    else if (key === "to") rows = rows.filter((r) => String(r[field as string] ?? "").slice(0, 10) <= String(want));
    else if (key === "exclude_stage") rows = rows.filter((r) => !w.split(",").includes(String(r[field as string] ?? "").toLowerCase()));
    else if (Array.isArray(field)) rows = rows.filter((r) => field.some((f) => String(r[f] ?? "").toLowerCase().includes(w)));
    else rows = rows.filter((r) => String(r[field] ?? "").toLowerCase() === w);
  }
  return rows;
}

/** The seeded ERP as one person sees it: their denied routes answer 403, and money is stripped as the ERP strips it. */
export function seededRead(principal: string): R3Ctx["read"] {
  const who = SEED.principals[principal];
  if (!who) throw new Error(`no principal ${principal} in seed.json`);
  return async (path, query) => {
    const q = query ?? {};
    if (who.deny.some((d) => path === d || path.startsWith(d))) return denied(path);
    const route = SEED.routes[path];
    if (!route) return { ok: false, status: 404, message: "Not found", note: "", target: path };
    let value: unknown;
    if (route.list) {
      const rows = filterRows(route, q);
      value = { [route.list]: rows, total: rows.length };
    } else if (route.variants) value = (route.variants.find((v) => !v.when || matches(v.when, q)) ?? { body: {} }).body;
    else value = route.body;
    return ok(who.money === "none" ? redactMoney(value, NONE).value : value, path);
  };
}

/** One golden case's answer, through the same code callTool runs (the quick answer, then withMetricsResult). */
export async function answerFor(c: Case): Promise<{ text: string; isError: boolean; note: string }> {
  const read = seededRead(c.principal);
  const now = SEED_NOW;
  if (c.tool === "metric_definition") {
    const o = metricDefinition(c.args, c.principal === "admin");
    return { text: JSON.stringify(o.body), isError: false, note: o.note };
  }
  if (c.tool === "sales_summary" || c.tool === "delivery_summary") {
    const w = resolveSummaryWindow(c.args, myToday(new Date(now)));
    if (!w) return { text: "bad window", isError: true, note: "" };
    const o = c.tool === "sales_summary" ? await salesSummaryReads(read, w) : await deliverySummaryReads(read, w, typeof c.args.since === "string" ? c.args.since : "2026-12-01");
    if (!o.main.ok) return { text: o.main.message, isError: true, note: o.main.note };
    const r = withMetricsResult(c.tool, { result: { content: [{ type: "text" as const, text: JSON.stringify(o.body()) }] } }, now);
    return { text: r.result.content[0].text, isError: false, note: "" };
  }
  const o = withMetricsResult(c.tool, await runRound3Tool({ read, origin: "https://erp.zztest.invalid", userId: 900001, now }, c.tool, c.args), now);
  return { text: o.result.content[0].text, isError: !!o.result.isError, note: o.note };
}

const isPlainObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** The grader's own path walker (a.b.0.c, [key=value] picks an array item), so a change to production code cannot move the grading. */
export function valueAt(body: unknown, path: string): unknown {
  let cur: unknown = body;
  for (const step of path.match(/\[[^\]]*\]|[^.]+/g) ?? []) {
    if (cur === undefined || cur === null) return undefined;
    const sel = /^\[(\w+)=(.*)\]$/.exec(step);
    if (sel) cur = Array.isArray(cur) ? cur.find((x) => isPlainObj(x) && String(x[sel[1]]) === sel[2]) : undefined;
    else if (/^\d+$/.test(step)) cur = Array.isArray(cur) ? cur[Number(step)] : undefined;
    else cur = isPlainObj(cur) ? cur[step] : undefined;
  }
  return cur;
}

/** The value a check looks at: a path into the JSON answer, or the whole text for "$text". */
export function actualOf(text: string, path: string): unknown {
  if (path === "$text") return text;
  try {
    return valueAt(JSON.parse(text), path);
  } catch {
    return undefined;
  }
}

/** Whether one check holds. */
export function passes(text: string, ch: Check): boolean {
  const v = actualOf(text, ch.path);
  if (ch.absent) return v === undefined;
  if (ch.contains !== undefined) return typeof v === "string" && v.includes(ch.contains);
  return JSON.stringify(v) === JSON.stringify(ch.equals);
}
