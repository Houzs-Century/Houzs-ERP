import { Hono } from "hono";
import { inArray } from "drizzle-orm";
import type { Env } from "../types";
import { getDb } from "../db/client";
import { hr_employees, sessions } from "../db/schema";
import { upgradeCode } from "../lib/system-upgrade";
import { clearRefusedClockIns, failedAnswers, heldCounts, refusedClockIns, settleFailed } from "../lib/system-upgrade-held";
import { requireAnyPermission, requireItPages, requirePermission } from "../middleware/auth";
import { requireActiveCompanyId } from "../scm/lib/companyScope";
import { audit } from "../services/audit";

const app = new Hono<{ Bindings: Env }>();

const NOT_SET = { error: "The maintenance switch is not set up on this server." } as const;

app.get("/held", requireItPages(), async (c) => {
  const code = upgradeCode(c.env);
  if (!code) return c.json({ waiting: 0, failed: [] });
  const [counts, failed] = await Promise.all([heldCounts(c.env, code), failedAnswers(c.env, code)]);
  return c.json({ waiting: counts.held, failed });
});

app.post("/held/:id/:how{again|settled}", requirePermission("*"), async (c) => {
  const code = upgradeCode(c.env);
  if (!code) return c.json(NOT_SET, 409);
  const again = c.req.param("how") === "again";
  const found = await settleFailed(c.env, code, c.req.param("id"), again);
  if (!found) return c.json({ error: "This answer is no longer on the list. Refresh the page." }, 404);
  await audit(c, { action: again ? "held_answer.put_back" : "held_answer.settled", entityType: "held_answer", entityId: c.req.param("id") });
  return c.json({ ok: true });
});

type Employee = { id: number; empNo: string; name: string };

app.get("/clock-ins", requireAnyPermission(["hr.employees.read", "hr.employees.manage"]), async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const code = upgradeCode(c.env);
  const lines = code ? await refusedClockIns(c.env, code) : [];
  if (lines.length === 0) return c.json({ rows: [] });
  const db = getDb(c.env);
  const keys = [...new Set(lines.map((l) => l.who).filter((who) => !who.startsWith("user:")))];
  const signIns = keys.length > 0
    ? await db.select({ token: sessions.token, userId: sessions.user_id }).from(sessions).where(inArray(sessions.token, keys))
    : [];
  const userOf = new Map(signIns.map((s) => [s.token, s.userId]));
  const userId = (who: string): number | undefined => (who.startsWith("user:") ? Number(who.slice(5)) : userOf.get(who));
  const ids = [...new Set(lines.flatMap((l) => userId(l.who) ?? []))];
  const people = ids.length > 0
    ? await db.select({ id: hr_employees.id, empNo: hr_employees.emp_no, name: hr_employees.name, userId: hr_employees.user_id, companyId: hr_employees.company_id })
        .from(hr_employees).where(inArray(hr_employees.user_id, ids))
    : [];
  const here = people.filter((p) => Number(p.companyId) === co.companyId);
  const employeeOf = new Map<number, Employee>(here.map((p) => [Number(p.userId), { id: p.id, empNo: p.empNo, name: p.name }]));
  const known = new Set(people.map((p) => Number(p.userId)));
  const rows = lines.flatMap((l) => {
    const user = userId(l.who) ?? -1;
    const employee = employeeOf.get(user) ?? null;
    return employee || !known.has(user) ? [{ id: l.id, at: l.at, employee }] : [];
  });
  return c.json({ rows });
});

app.post("/clock-ins/done", requirePermission("hr.employees.manage"), async (c) => {
  const code = upgradeCode(c.env);
  if (!code) return c.json(NOT_SET, 409);
  const body = await c.req.json<{ ids?: unknown }>().catch(() => ({ ids: null }));
  const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string").slice(0, 500) : [];
  if (ids.length === 0) return c.json({ error: "Pick at least one line." }, 400);
  await clearRefusedClockIns(c.env, code, ids);
  await audit(c, { action: "refused_clock_ins.done", entityType: "refused_clock_ins", entityId: String(ids.length) });
  return c.json({ ok: true });
});

export default app;
