import type { AuthUser } from "./auth";
import type { DocRead } from "./mcp-get-document";
import type { ReviewPair, ReviewResult } from "./mcp-route-reviews";
import { inLine as show } from "./mcp-shown";
import { POS_COMBO_COMPANY_CODE } from "../scm/lib/pos-sofa-combos";
import { PRICE_LEVEL_NAME } from "../scm/lib/sofa-fabric-tiers";
import { ORDINARY_SOFA_TIER, SOFA_PRICE_TIERS } from "../scm/shared/sofa-combo-pricing";
import { fmtDate } from "../../../shared/src/vendor/shared/format";

type Obj = Record<string, unknown>;
type Deps = { user: AuthUser; read(path: string, company: string | null): Promise<DocRead> };

const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const refuse = (why: string): ReviewResult => ({ ok: false, why });
const minutes = (n: unknown): string => `${String(n)} minute${n === 1 ? "" : "s"}`;

const nextMonth = (p: string): string => {
  const [y, m] = p.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

/** Who, which day, and how late it counts now against what it would count: the route itself takes only an employee number. */
export async function reviewLateDay(deps: Deps, body: Obj, company: string | null): Promise<ReviewResult> {
  const day = typeof body.workDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.workDate) ? body.workDate : "";
  const id = Number(body.employeeId);
  if (!day) return refuse("the day must be given as year-month-day");
  if (!Number.isInteger(id) || id <= 0) return refuse("the employee must be given by the ID the employee list shows");
  const staff = await deps.read("/api/hr/employees", company);
  if (!staff.ok) return refuse(`the employee list could not be read as you (HTTP ${staff.status})`);
  const who = list(obj(staff.value).employees).find((e) => Number(e.id) === id);
  if (!who) return refuse("that employee is not in the company you are working in");

  let found: Obj | undefined;
  for (const period of [day.slice(0, 7), nextMonth(day.slice(0, 7))]) {
    const r = await deps.read(`/api/hr/late-days?period=${period}&employeeId=${id}`, company);
    if (!r.ok) return refuse(`the late days could not be read as you (HTTP ${r.status})`);
    const hit = list(obj(r.value).days).find((d) => d.workDate === day);
    if (!hit) continue;
    if (obj(r.value).locked === true) return refuse(`the payroll that pays ${fmtDate(day)} is finalised. Set it back to draft first`);
    found ??= hit;
  }
  if (!found) return refuse(`${String(who.name)} was not late on ${fmtDate(day)}`);

  const undo = body.lateMin === null;
  const punch = Number(found.punchLateMin);
  const next = undo ? punch : body.lateMin;
  if (typeof next !== "number" || !Number.isInteger(next) || next < 0) return refuse("the late minutes must be a whole number, 0 to cancel the lateness");
  if (!undo && next >= punch) return refuse(`the clock says ${minutes(punch)} late, so the new figure must be lower, or 0 to cancel the lateness`);
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!undo && !reason) return refuse("a reason is needed for the change");
  const was = obj(found.adjustment);
  if (undo && !was.reason) return refuse(`HR has not changed the lateness of ${fmtDate(day)}, so there is nothing to undo`);
  const pairs: ReviewPair[] = [
    { field: "Late", before: minutes(found.lateMin), after: next === 0 ? "0 minutes (not late)" : undo ? `${minutes(next)} (back to what the clock says)` : minutes(next) },
    { field: "Reason", before: was.reason ? show(was.reason) : "(none)", after: undo ? "(removed)" : show(reason) },
  ];
  return {
    ok: true,
    lines: [
      `Employee: ${show(who.name)} (${show(who.empNo ?? who.emp_no)})`,
      `Day: ${fmtDate(day)}. Clocked in at ${show(found.clockIn)}, the shift starts at ${show(found.shiftStart)}.`,
      "The clock record itself does not change. That day's hours and the draft payslip are worked out again, so the attendance allowance and deductions may change.",
    ],
    pairs,
    pin: JSON.stringify([id, day, found.punchLateMin, found.lateMin, was.reason ?? null]),
  };
}

const MOST_FABRICS = 60;
const tierWord = (code: unknown): string | null => {
  const tier = SOFA_PRICE_TIERS.find((t) => t === code);
  return tier ? PRICE_LEVEL_NAME[tier] : null;
};

const sofaTierNow = (f: Obj): string => {
  const own = tierWord(f.pos_sofa_price_tier);
  if (own) return own;
  const houzs = tierWord(f.sofa_price_tier);
  return houzs ? `${houzs} (taken from the Houzs fabric list)` : `${tierWord(ORDINARY_SOFA_TIER)} (the usual price, nothing is set)`;
};

const FABRIC_PRICED = {
  SOFA: { one: "sofa", many: "Sofas", column: "pos_sofa_price_tier", now: sofaTierNow },
  BEDFRAME: { one: "bedframe", many: "Bedframes", column: "pos_bedframe_price_tier", now: (f: Obj) => tierWord(f.pos_bedframe_price_tier) ?? `${sofaTierNow(f)}, as its sofas` },
} as const;

/** Every fabric by code and name with the tier it sells at now: the route itself takes only record ids. */
export async function reviewFabricTier(deps: Deps, body: Obj, company: string | null): Promise<ReviewResult> {
  if (company !== POS_COMBO_COMPANY_CODE) return refuse(`sofas and bedframes are priced by fabric for ${POS_COMBO_COMPANY_CODE} only, so ask for it with company ${POS_COMBO_COMPANY_CODE}`);
  const category = body.category === undefined ? "SOFA" : body.category;
  if (category !== "SOFA" && category !== "BEDFRAME") return refuse("the category must be SOFA or BEDFRAME");
  const what = FABRIC_PRICED[category];
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids.filter((x): x is string => typeof x === "string" && x !== ""))] : [];
  if (!ids.length || !Array.isArray(body.ids) || ids.length !== body.ids.length) return refuse("each fabric must be given once, by the ID the fabric list shows");
  if (ids.length > MOST_FABRICS) return refuse(`${ids.length} fabrics are too many to show you on one card. Ask for ${MOST_FABRICS} or fewer at a time`);
  const to = tierWord(body.tier);
  if (!to) return refuse(`the price tier must be one of ${SOFA_PRICE_TIERS.join(", ")}`);
  const r = await deps.read("/api/scm/fabric-tracking/lite", company);
  if (!r.ok) return refuse(`the fabrics could not be read as you (HTTP ${r.status})`);
  const all = new Map(list(obj(r.value).fabrics).map((f) => [String(f.id), f]));
  const missing = ids.filter((x) => !all.has(x)).length;
  if (missing) return refuse(`${missing} of the ${ids.length} fabrics ${missing === 1 ? "is" : "are"} not in this company's fabric list`);
  const rows = ids.map((x) => obj(all.get(x)));
  const same = rows.filter((f) => f[what.column] === body.tier).length;
  if (same === rows.length) return refuse(`${rows.length === 1 ? "this fabric already sells" : "these fabrics already sell"} ${what.one}s at ${to}`);
  return {
    ok: true,
    lines: [
      `Fabrics: ${rows.length}`,
      `${what.many} in ${rows.length === 1 ? "this fabric" : "these fabrics"} sell at ${to} on the 2990 till from now on, and one with no price there cannot be sold in it. An order already made keeps its price unless somebody changes the ${what.one} or its fabric on it.`,
    ],
    pairs: rows.map((f) => ({
      field: `${show(f.fabric_code)}${f.fabric_description && f.fabric_description !== f.fabric_code ? `, ${show(f.fabric_description)}` : ""}`,
      before: what.now(f),
      after: to,
    })),
    pin: JSON.stringify([category, rows.map((f) => [f.id, f.pos_bedframe_price_tier ?? null, f.pos_sofa_price_tier ?? null, f.sofa_price_tier ?? null])]),
  };
}
