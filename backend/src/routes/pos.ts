import { Hono, type Context } from "hono";
import type { Env } from "../types";
import { auth, requirePermission } from "../middleware/auth";
import { companyContext } from "../middleware/companyContext";
import { hasPermission } from "../services/permissions";
import { isDirectorUser } from "../services/pmsAccess";
import { hasPositionCapability, type PositionCapabilityCaller } from "../services/positionCapabilities";
import {
  createSession,
  generateToken,
  verifyPassword,
  hashPassword,
  SESSION_ORIGIN_POS,
} from "../services/auth";
import { clientIp } from "../middleware/rateLimit";
import { writeAudit } from "../services/audit";
import { clearAttempts, posPinKeys, reserveAttempts, settleAttempts, staffKey, stepUpKey, totpKey, type AttemptKey } from "../services/attemptGuard";
import { authenticateDeviceToken } from "./pos-device";
import { stepUpRefusal, targetControlRefusal, targetPrivilegeRefusal } from "./lib/actor-grant-gate";
import { posPinWriteRefusal, readPosPinStatus, setPosPinForUser } from "../services/posPin";
import { getSupabaseService } from "../db/supabase";
import { loadKpiUnitsByDoc } from "../scm/lib/kpi-units";
import { kpiSenForDocs, posKpiSenForDocs, posRuleFlags, splitScopeRevenue, type PosKpiRule } from "../scm/lib/pos-kpi-split";
import { loadPos2990KpiRules } from "../scm/lib/pos-2990-kpi-rules";
import { readSalesPlace, salesPlaceFacet, salesPlaceSql, type SalesPlaceEntry } from "../scm/lib/pos-sales-place";
import { loadCompanyVenueRenames } from "../scm/lib/venue-renames";
import { loadFairsByIds, type FairDb } from "../scm/lib/fair-binding";
import type { FairProjectRow } from "../scm/lib/fair-options";
import { activeCompanySql } from "../scm/lib/companyScope";
import { pickReport, reportStaff } from "../scm/lib/salesScope";

type Vars = { user?: { id: number; impersonator?: { id: number } | null }; companyId?: number; sessionOrigin?: string };
const pos = new Hono<{ Bindings: Env; Variables: Vars }>();

const isPin = (v: unknown): v is string => typeof v === "string" && /^\d{6}$/.test(v);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMING_EQUALISER_HASH = "BF3yX+3ocRPnH9KBKydn5A==$5iHFIc7Z3t8/vEm8jA4GuwdjcaL5/yajl4dWitx/PBU=";
const TOTP_CHALLENGE_TTL_SECONDS = 5 * 60;
const ipOf = (c: { req: { header(name: string): string | undefined } }) => clientIp(c as Parameters<typeof clientIp>[0]);

const gateCtx = (c: Context<{ Bindings: Env; Variables: Vars }>) => c as unknown as Context<{ Bindings: Env }>;

async function pairedTerminal(c: Context<{ Bindings: Env; Variables: Vars }>) {
  const t = await authenticateDeviceToken(c.env, c.req.header("X-POS-Device"));
  if (typeof t === "string") return { refusal: c.json({ error: t, message: "Pair this tablet in POS Admin > Terminals first." }, 401) };
  const asked = c.req.header("x-company-id");
  if (asked && Number(asked) !== t.company_id) return { refusal: c.json({ error: "device_company_mismatch" }, 403) };
  return { terminal: t };
}

async function guardRefusal(
  c: Context<{ Bindings: Env; Variables: Vars }>,
  keys: ReadonlyArray<AttemptKey>,
  unavailable: string,
  meta: Record<string, unknown>,
): Promise<Response | null> {
  let verdict;
  try {
    verdict = await reserveAttempts(c.env.DB, keys);
  } catch (e) {
    console.error("[pos] attempt guard unavailable", e);
    return c.json({ error: unavailable, message: "PIN checks are unavailable right now. Try again shortly." }, 503);
  }
  for (const kind of verdict.newlyLocked) {
    await writeAudit(c.env, {
      action: kind === "company" ? "auth.pos_pin.company_throttled" : "auth.pos_pin.locked",
      entityType: "pos_pin_guard",
      entityId: null,
      actorId: c.get("user")?.id ?? null,
      summary: kind === "company" ? "POS PIN guesses across the company hit the cap; PIN sign-in paused for a minute" : `POS PIN ${kind} key locked after repeated wrong guesses`,
      meta: { ...meta, kind },
      ip: ipOf(c),
    });
  }
  if (!verdict.allowed) return c.json({ error: "too_many_attempts", retryAfter: verdict.retryAfter }, 429);
  return null;
}

pos.post("/pin-login", async (c) => {
  const paired = await pairedTerminal(c);
  if (paired.refusal) return paired.refusal;
  const terminal = paired.terminal;
  let body: { staffId?: string; pin?: string };
  try { body = await c.req.json(); } catch { return c.json({ error: "invalid_json" }, 400); }
  const staffId = String(body.staffId ?? "").trim();
  const pin = body.pin;
  if (!staffId) return c.json({ error: "staff_required" }, 400);
  if (!UUID_RE.test(staffId)) return c.json({ error: "bad_pin" }, 401);
  if (!isPin(pin)) return c.json({ error: "pin_invalid" }, 400);
  const DB = c.env.DB;
  const ip = ipOf(c);
  const keys = posPinKeys({ staffId, terminalId: terminal.id, companyId: terminal.company_id });
  const refused = await guardRefusal(c, keys, "pin_login_unavailable", { terminal_id: terminal.id, company_id: terminal.company_id, staff_id: staffId });
  if (refused) return refused;

  const row = await DB.prepare(
    `SELECT p.pin_hash, s.user_id, pn.slug AS position_slug, u.status, u.totp_enabled
       FROM scm.pos_pins p
       JOIN scm.staff s ON s.id = p.staff_id
       JOIN public.user_companies uc ON uc.user_id = s.user_id AND uc.company_id = ?
       LEFT JOIN public.users u ON u.id = s.user_id
       LEFT JOIN public.positions pn ON pn.id = u.position_id
      WHERE p.staff_id = ?`,
  ).bind(terminal.company_id, staffId).first<{ pin_hash: string; user_id: number | null; position_slug: string | null; status: string | null; totp_enabled: number | boolean | null }>();

  const ok = await verifyPassword(pin, row?.pin_hash || TIMING_EQUALISER_HASH);
  if (!row || row.user_id == null || !ok) return c.json({ error: "bad_pin" }, 401);
  if (row.status !== "active") return c.json({ error: "account_disabled" }, 403);
  if (!row.position_slug || !row.position_slug.startsWith("sales")) {
    return c.json({ error: "not_pos_role" }, 403);
  }

  await settleAttempts(DB, keys);
  const userId = Number(row.user_id);
  if (row.totp_enabled) {
    const kv = c.env.SESSION_CACHE;
    if (!kv) return c.json({ error: "Two-factor is temporarily unavailable. Try again shortly." }, 503);
    const challenge = generateToken();
    await kv.put(`2fa:${challenge}`, `${userId}:0:pos`, { expirationTtl: TOTP_CHALLENGE_TTL_SECONDS });
    return c.json({ totp_required: true, challenge, staffId });
  }
  const token = await createSession(c.env, userId, SESSION_ORIGIN_POS);
  await writeAudit(c.env, {
    action: "auth.pos_pin.login",
    entityType: "user",
    entityId: userId,
    actorId: userId,
    summary: `POS PIN sign-in on terminal ${terminal.code}`,
    meta: { terminal_id: terminal.id, staff_id: staffId },
    ip,
  });
  return c.json({ token, userId, staffId });
});

pos.get("/sales-staff", async (c) => {
  const paired = await pairedTerminal(c);
  if (paired.refusal) return paired.refusal;
  const companyId = paired.terminal.company_id;
  const rows = await c.env.DB.prepare(
    `SELECT s.id, s.staff_code, s.name, (p.staff_id IS NOT NULL) AS has_pin
       FROM scm.staff s
       JOIN public.user_companies uc ON uc.user_id = s.user_id AND uc.company_id = ?
       LEFT JOIN public.users u ON u.id = s.user_id
       LEFT JOIN public.positions pn ON pn.id = u.position_id
       LEFT JOIN scm.pos_pins p ON p.staff_id = s.id
      WHERE s.active = true AND s.user_id IS NOT NULL
        AND pn.slug LIKE 'sales%'
      ORDER BY s.name`,
  ).bind(companyId).all<{ id: string; staff_code: string; name: string; has_pin: boolean }>();
  return c.json({ staff: rows.results ?? [] });
});

async function callerStaffId(c: Context<{ Bindings: Env; Variables: Vars }>): Promise<string | null> {
  const uid = c.get("user")?.id;
  if (uid == null) return null;
  const s = await c.env.DB.prepare(`SELECT id FROM scm.staff WHERE user_id = ?`).bind(uid).first<{ id: string }>();
  return s?.id ?? null;
}

const IMPERSONATION_REFUSAL = { error: "impersonation_not_allowed", message: "Sign in as yourself to do this." } as const;

async function checkOwnPin(c: Context<{ Bindings: Env; Variables: Vars }>, staffId: string, pin: string): Promise<Response | "ok" | "no_pin"> {
  const row = await c.env.DB.prepare(`SELECT pin_hash FROM scm.pos_pins WHERE staff_id = ?`).bind(staffId).first<{ pin_hash: string }>();
  if (!row) return "no_pin";
  const keys = [staffKey(staffId)];
  const refused = await guardRefusal(c, keys, "pin_check_unavailable", { staff_id: staffId });
  if (refused) return refused;
  if (!(await verifyPassword(pin, row.pin_hash))) return c.json({ error: "bad_pin", valid: false, ok: false }, 401);
  await settleAttempts(c.env.DB, keys);
  return "ok";
}

pos.post("/set-pin", auth, async (c) => {
  if (c.get("user")?.impersonator) return c.json(IMPERSONATION_REFUSAL, 403);
  let body: { pin?: string; current_pin?: string; confirm_password?: string; confirm_code?: string };
  try { body = await c.req.json(); } catch { return c.json({ error: "invalid_json" }, 400); }
  if (!isPin(body.pin)) return c.json({ error: "pin_invalid" }, 400);
  const staffId = await callerStaffId(c);
  if (!staffId) return c.json({ error: "no_staff_row" }, 400);
  if (isPin(body.current_pin)) {
    const checked = await checkOwnPin(c, staffId, body.current_pin);
    if (checked instanceof Response) return checked;
    if (checked === "no_pin") {
      const stepUp = await stepUpRefusal(gateCtx(c), body);
      if (stepUp) return c.json(stepUp.body, stepUp.status);
    }
  } else {
    const stepUp = await stepUpRefusal(gateCtx(c), body);
    if (stepUp) return c.json(stepUp.body, stepUp.status);
  }
  const hash = await hashPassword(body.pin!);
  await c.env.DB.prepare(
    `INSERT INTO scm.pos_pins (staff_id, pin_hash, updated_at) VALUES (?, ?, now())
       ON CONFLICT (staff_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, updated_at = now()`,
  ).bind(staffId, hash).run();
  const uid = c.get("user")?.id ?? null;
  await writeAudit(c.env, { action: "user.pos_pin.self_set", entityType: "user", entityId: uid, actorId: uid, summary: "Changed own POS PIN", meta: { staff_id: staffId }, ip: ipOf(c) });
  return c.json({ ok: true });
});

async function staffIdForUser(c: Context<{ Bindings: Env; Variables: Vars }>, userId: number): Promise<string | null> {
  const s = await c.env.DB.prepare(`SELECT id FROM scm.staff WHERE user_id = ?`).bind(userId).first<{ id: string }>();
  return s?.id ?? null;
}
pos.post("/admin-set-pin/:userId", auth, requirePermission("users.manage"), async (c) => {
  const userId = Number(c.req.param("userId"));
  if (!Number.isInteger(userId) || userId <= 0) return c.json({ error: "bad_user" }, 400);
  let body: { pin?: string; confirm_password?: string; confirm_code?: string };
  try { body = await c.req.json(); } catch { return c.json({ error: "invalid_json" }, 400); }
  if (!isPin(body.pin)) return c.json({ error: "pin_invalid" }, 400);
  if (c.get("user")?.impersonator) return c.json(IMPERSONATION_REFUSAL, 403);
  const targetRefused = await targetControlRefusal(gateCtx(c), userId);
  if (targetRefused) return c.json(targetRefused.body, targetRefused.status);
  const stepUp = await stepUpRefusal(gateCtx(c), body);
  if (stepUp) return c.json(stepUp.body, stepUp.status);
  const refusal = posPinWriteRefusal(await readPosPinStatus(c.env, userId));
  if (refusal) return c.json(refusal, 409);
  const written = await setPosPinForUser(c.env, userId, body.pin!);
  if (!written) return c.json({ error: "no_staff_row", message: "This member has no sales profile yet." }, 409);
  await writeAudit(c.env, { action: "user.pos_pin.set", entityType: "user", entityId: userId, actorId: c.get("user")?.id ?? null, summary: `Admin set the POS PIN of user #${userId}`, ip: ipOf(c) });
  return c.json({ ok: true });
});

pos.get("/admin-pin-status/:userId", auth, requirePermission("users.manage"), async (c) => {
  const userId = Number(c.req.param("userId"));
  if (!Number.isInteger(userId) || userId <= 0) return c.json({ error: "bad_user" }, 400);
  return c.json(await readPosPinStatus(c.env, userId));
});
pos.post("/admin-reset-pin/:userId", auth, requirePermission("users.manage"), async (c) => {
  const userId = Number(c.req.param("userId"));
  if (!Number.isInteger(userId) || userId <= 0) return c.json({ error: "bad_user" }, 400);
  const targetRefused = await targetPrivilegeRefusal(gateCtx(c), userId);
  if (targetRefused) return c.json(targetRefused.body, targetRefused.status);
  const staffId = await staffIdForUser(c, userId);
  if (!staffId) return c.json({ error: "no_staff_row", message: "This member has no sales profile yet." }, 409);
  await c.env.DB.prepare(`DELETE FROM scm.pos_pins WHERE staff_id = ?`).bind(staffId).run();
  await clearAttempts(c.env.DB, [staffKey(staffId)]);
  await writeAudit(c.env, { action: "user.pos_pin.clear", entityType: "user", entityId: userId, actorId: c.get("user")?.id ?? null, summary: `Admin cleared the POS PIN of user #${userId}`, ip: ipOf(c) });
  return c.json({ ok: true, cleared: true });
});

pos.post("/admin-unlock-pin/:userId", auth, requirePermission("users.manage"), async (c) => {
  const userId = Number(c.req.param("userId"));
  if (!Number.isInteger(userId) || userId <= 0) return c.json({ error: "bad_user" }, 400);
  let body: { confirm_password?: string; confirm_code?: string } = {};
  try { body = await c.req.json(); } catch { body = {}; }
  if (c.get("user")?.impersonator) return c.json(IMPERSONATION_REFUSAL, 403);
  const targetRefused = await targetControlRefusal(gateCtx(c), userId);
  if (targetRefused) return c.json(targetRefused.body, targetRefused.status);
  const stepUp = await stepUpRefusal(gateCtx(c), body);
  if (stepUp) return c.json(stepUp.body, stepUp.status);
  const staffId = await staffIdForUser(c, userId);
  await clearAttempts(c.env.DB, [...(staffId ? [staffKey(staffId)] : []), totpKey(userId), stepUpKey(userId)]);
  await writeAudit(c.env, { action: "user.pos_pin.unlock", entityType: "user", entityId: userId, actorId: c.get("user")?.id ?? null, summary: `Admin lifted the PIN, 2FA and step-up locks of user #${userId}`, ip: ipOf(c) });
  return c.json({ ok: true, unlocked: true });
});

pos.post("/verify-pin", auth, async (c) => {
  let body: { pin?: string };
  try { body = await c.req.json(); } catch { return c.json({ error: "invalid_json" }, 400); }
  if (!isPin(body.pin)) return c.json({ error: "pin_invalid" }, 400);
  const staffId = await callerStaffId(c);
  if (!staffId) return c.json({ error: "no_staff_row" }, 400);
  const checked = await checkOwnPin(c, staffId, body.pin!);
  if (checked === "no_pin") return c.json({ valid: false, ok: false });
  if (checked instanceof Response) return checked.status === 401 ? c.json({ valid: false, ok: false }) : checked;
  return c.json({ valid: true, ok: true });
});

// global /api/* companyContext, which must stay off pin-login), so without it
/** May this caller point the Personal KPI tile at ANOTHER salesperson?
 *
 *  EXPORTED AND PURE so the test EXECUTES it. Its two predecessors both died
 *  in ways a source-text pin cannot see: canViewAllSales(c) was called with a
 *  context whose houzsUser is never set on this route (gate permanently
 *  closed), and then hasPermission was handed the USER where it takes the
 *  PERMISSIONS — `user.has is not a function`, a 500 on every sales-stats read,
 *  both tiles "Couldn't load" (2026-08-20, reported with a screenshot both
 *  times). An `as never` cast silenced the compiler on the second one. The
 *  test now calls this function with real shapes instead of matching its
 *  spelling. */
export function canTargetSalesperson(
  caller: { position_name?: string | null; permissions_set?: ReadonlySet<string>; permissions?: ReadonlyArray<string> } | null | undefined,
  wantSalesperson: string,
): boolean {
  if (wantSalesperson === "" || wantSalesperson === "all") return false;
  const perms = caller?.permissions_set ?? caller?.permissions ?? [];
  return hasPermission(perms, "scm.so.view_all")
    || isDirectorUser({ position_name: caller?.position_name ?? null, permissions_set: caller?.permissions_set } as never);
}

/** The caller's Team Directory team (`users.division`, free text) as the key
 *  the Team card matches on: trimmed + lowercased, the AudiencePicker rule.
 *  null = no team, so no Team card. Exported so the test runs it. */
/** The Roles & Permissions capability that turns the Team card on (ticket
 *  2990-0045, Lim 2026-11-10: sales may not see colleagues' figures without
 *  approval). Per Title; granted to Sales Director only, by SQL. */
export const TEAM_TOTAL_CAPABILITY = "pos.sales.teamTotal";

export function salesTeamKey(division: string | null | undefined): { name: string; key: string } | null {
  const name = (division ?? "").trim();
  return name ? { name, key: name.toLowerCase() } : null;
}

const KPI_MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
pos.get("/sales-stats", auth, companyContext, async (c) => {
  // company-scope: scoped by string-built SQL the checker cannot see — :366 pushes `company_id = ?` into `conds` from the companyContext value read at :298, and every statement below joins `conds` into its own WHERE (aggSql :368, docSql :396), so all four reads carry the predicate. The KPI resolve at :411 takes companyId as an explicit argument and is guarded on it being present. NOT a cross-company surface: companyContext is on the registration line precisely because /api/pos is mounted pre-auth and would otherwise pool both companies. Verified 2026-08-26.
  const DB = c.env.DB;
  const uid = c.get("user")?.id;
  const me = uid == null ? null : await DB.prepare(
    `SELECT id, name, showroom_id FROM scm.staff WHERE user_id = ?`,
  ).bind(uid).first<{ id: string; name: string; showroom_id: string | null }>();
  const companyId = (c.get("companyId") as number | undefined) ?? null;

  const wantSalesperson = (c.req.query("salesperson") || "").trim();
  const mayTarget = canTargetSalesperson(
    c.get("user") as Parameters<typeof canTargetSalesperson>[0],
    wantSalesperson,
  );
  const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const reports = me ? await reportStaff(c.env, uid) : [];
  const target = mayTarget
    ? await DB.prepare(UUID_RX.test(wantSalesperson)
        ? `SELECT id, name FROM scm.staff WHERE id = ? LIMIT 1`
        : `SELECT id, name FROM scm.staff WHERE name = ? LIMIT 1`)
        .bind(wantSalesperson).first<{ id: string; name: string }>()
    : pickReport(reports, wantSalesperson);

  const fromYmd = c.req.query("from") || null;
  const toYmd = c.req.query("to") || null;
  const nowMy = new Date(Date.now() + 8 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const monthStart = fromYmd ?? `${nowMy.getUTCFullYear()}-${pad(nowMy.getUTCMonth() + 1)}-01`;
  const monthEnd = toYmd;
  const monthLabel = fromYmd
    ? `${fromYmd}${toYmd ? ` – ${toYmd}` : ""}`
    : `${KPI_MONTHS[nowMy.getUTCMonth()]} ${nowMy.getUTCFullYear()}`;
  const place = readSalesPlace(c.req.query("project"), c.req.query("venue"));

  const empty = {
    monthLabel, monthStart, monthEnd, staffName: me?.name ?? "",
    showroomScope: me?.showroom_id ? "showroom" : "company",
    showroomTotal: 0, showroomCount: 0, showroomProducts: 0, showroomService: 0, showroomKpi: 0,
    personalTotal: 0, personalCount: 0, personalProducts: 0, personalService: 0, personalKpi: 0,
    reports,
    place, places: [] as SalesPlaceEntry[],
  };
  if (!me) return c.json(empty);

  // Shared period + company + status predicate.
  // DRAFT is COUNTED here, deliberately. #2356 excluded it on the reasoning that
  // a draft is not a sale, which is true of commission and of the MTD reports —
  // but this card is not a commission figure. It is the salesperson's pipeline
  // for the month, and the owner wants a started order to appear in it.
  // The mismatch #2356 was chasing (card 28, board 1) is closed from the other
  // side instead: GET /mfg-sales-orders/mine now returns drafts too, so the
  // board lists the same 28 orders this card counts. Change the two together or
  // they drift apart again.
  const conds = ["NOT on_hold", "status::text NOT IN ('CANCELLED','ON_HOLD')", "so_date >= ?"];
  const binds: unknown[] = [monthStart];
  if (toYmd) { conds.push("so_date <= ?"); binds.push(toYmd); }
  if (companyId != null) { conds.push("company_id = ?"); binds.push(Number(companyId)); }

  const aggSql = (extraWhere: string) =>
    `SELECT count(*)::int AS cnt,
            COALESCE(sum(total_revenue_sen),0)::bigint AS total_sen,
            COALESCE(sum(COALESCE(mattress_sofa_sen,0)+COALESCE(bedframe_sen,0)+COALESCE(accessories_sen,0)+COALESCE(others_sen,0)),0)::bigint AS goods_sen
       FROM scm.mfg_sales_orders
      WHERE ${[...conds, extraWhere].join(" AND ")}`;

  let showroomWhere = "true";
  const showroomBinds: unknown[] = [];
  if (me.showroom_id) {
    // company-scope: scm.staff is a shared master with no company_id; the SO totals are scoped by conds
    const mates = await DB.prepare(`SELECT id FROM scm.staff WHERE showroom_id = ?`)
      .bind(me.showroom_id).all<{ id: string }>();
    const ids = (mates.results ?? []).map((r) => r.id);
    if (ids.length === 0) return c.json(empty);
    showroomWhere = `salesperson_id IN (${ids.map(() => "?").join(",")})`;
    showroomBinds.push(...ids);
  }

  const mayTeam = hasPositionCapability(
    c.get("user") as PositionCapabilityCaller | undefined,
    TEAM_TOTAL_CAPABILITY,
  );
  const meUser = mayTeam
    ? await DB.prepare(`SELECT department_id, division FROM public.users WHERE id = ?`)
        .bind(uid).first<{ department_id: number | null; division: string | null }>()
    : null;
  const team = mayTeam && meUser?.department_id != null ? salesTeamKey(meUser.division) : null;
  let teamIds: string[] = [];
  if (team) {
    const rows = await DB.prepare(
      `SELECT s.id FROM scm.staff s JOIN public.users u ON u.id = s.user_id
        WHERE u.department_id = ? AND lower(btrim(u.division)) = ?`,
    ).bind(meUser!.department_id, team.key).all<{ id: string }>();
    teamIds = (rows.results ?? []).map((r) => r.id);
  }
  const teamWhere = teamIds.length > 0 ? `salesperson_id IN (${teamIds.map(() => "?").join(",")})` : null;

  // company-scope: the same `conds` as aggSql below (company_id = ? at the top
  // of this handler) plus the Showroom card's own scope.
  const placeRows = await DB.prepare(
    `SELECT project_id AS projectid, min(btrim(coalesce(venue, ''))) AS venuename, count(*)::int AS cnt
       FROM scm.mfg_sales_orders
      WHERE ${[...conds, showroomWhere].join(" AND ")}
      GROUP BY project_id, CASE WHEN project_id IS NULL THEN lower(btrim(coalesce(venue, ''))) END`,
  ).bind(...binds, ...showroomBinds).all<Record<string, unknown>>();
  const placeRowList = placeRows.results;
  let events = new Map<number, FairProjectRow>();
  try {
    events = await loadFairsByIds(
      DB as unknown as FairDb,
      activeCompanySql(c, "p.company_id"),
      placeRowList.map((r) => Number(r.projectid)).filter(Number.isInteger),
    );
  } catch { }
  const renames = await loadCompanyVenueRenames(DB, companyId);
  const places = salesPlaceFacet(placeRowList, events, renames);
  const placeClause = salesPlaceSql(place, renames);
  if (placeClause) { conds.push(placeClause.sql); binds.push(...placeClause.binds); }

  type Agg = { cnt: number; total_sen: number; goods_sen: number };
  // company-scope: `conds` carries `company_id = ?` (built at :366 from the
  // companyContext value read at :298) and aggSql joins it into every WHERE, so
  // the predicate is on both statements — assembled, which is why the scanner
  // cannot see it. Verified 2026-08-26.
  const showroomRow = await DB.prepare(aggSql(showroomWhere)).bind(...binds, ...showroomBinds).first<Agg>();
  const personalRow = await DB.prepare(aggSql("salesperson_id = ?"))
    .bind(...binds, target?.id ?? me.id).first<Agg>();
  // company-scope: same aggSql, so the same `conds` (company_id = ?).
  const teamRow = teamWhere
    ? await DB.prepare(aggSql(teamWhere)).bind(...binds, ...teamIds).first<Agg>()
    : null;

  // company-scope: same `conds` as aggSql above — identical WHERE, identical
  // binds, so this cannot read an order the aggregate did not count. Verified
  // 2026-08-26.
  const docSql = (extraWhere: string) =>
    `SELECT doc_no, so_date::text AS so_date FROM scm.mfg_sales_orders WHERE ${[...conds, extraWhere].join(" AND ")}`;
  // company-scope: both reads use docSql, whose WHERE is the same `conds` the
  // aggregate uses — the company predicate is in there, assembled at :366.
  // Verified 2026-08-26.
  const showroomDocs = await DB.prepare(docSql(showroomWhere))
    .bind(...binds, ...showroomBinds).all<{ doc_no: string; so_date: string | null }>();
  const personalDocs = await DB.prepare(docSql("salesperson_id = ?"))
    .bind(...binds, target?.id ?? me.id).all<{ doc_no: string; so_date: string | null }>();
  const showroomDocNos = showroomDocs.results.map((r) => r.doc_no);
  const personalDocNos = personalDocs.results.map((r) => r.doc_no);
  // company-scope: same docSql, same `conds`.
  const teamDocs = teamWhere
    ? (await DB.prepare(docSql(teamWhere)).bind(...binds, ...teamIds).all<{ doc_no: string; so_date: string | null }>())
        .results
    : [];
  const teamDocNos = teamDocs.map((r) => r.doc_no);
  const soDateByDoc = new Map(
    [...showroomDocs.results, ...personalDocs.results, ...teamDocs].map((r) => [r.doc_no, r.so_date] as const),
  );

  let kpiFlags: Awaited<ReturnType<typeof loadKpiUnitsByDoc>>["flags"] = [];
  let kpiUnitsByDoc: Awaited<ReturnType<typeof loadKpiUnitsByDoc>>["unitsByDoc"] = new Map();
  const uses2990Rules = Number(companyId) === 2;
  let rules2990: PosKpiRule[] = [];
  let kpiUnavailable = false;
  const anyDocs = showroomDocNos.length > 0 || personalDocNos.length > 0 || teamDocNos.length > 0;
  if (uses2990Rules && anyDocs) {
    try {
      rules2990 = await loadPos2990KpiRules(c.req.header("authorization"));
    } catch (e) {
      kpiUnavailable = true;
      console.error("[pos/sales-stats] 2990 KPI rules unavailable", e instanceof Error ? e.message : String(e));
    }
  }
  if (companyId != null && anyDocs && !(uses2990Rules && rules2990.length === 0)) {
    try {
      const kpi = await loadKpiUnitsByDoc(
        getSupabaseService(c.env),
        [...new Set([...showroomDocNos, ...personalDocNos, ...teamDocNos])],
        Number(companyId),
        uses2990Rules ? posRuleFlags(rules2990) : undefined,
      );
      kpiFlags = kpi.flags;
      kpiUnitsByDoc = kpi.unitsByDoc;
    } catch (e) {
      return c.json(
        { error: "kpi_failed", reason: e instanceof Error ? e.message : String(e) },
        500,
      );
    }
  }
  const card = (r: Agg | null, docNos: string[]) => ({
    ...splitScopeRevenue({
      totalSen: Number(r?.total_sen ?? 0),
      goodsSen: Number(r?.goods_sen ?? 0),
      kpiSen: uses2990Rules
        ? posKpiSenForDocs(docNos, kpiUnitsByDoc, rules2990, soDateByDoc)
        : kpiSenForDocs(docNos, kpiUnitsByDoc, kpiFlags),
    }),
    count: Number(r?.cnt ?? 0),
  });
  const s = card(showroomRow, showroomDocNos);
  const p = card(personalRow, personalDocNos);
  const t = teamWhere ? card(teamRow, teamDocNos) : null;

  return c.json({
    monthLabel, monthStart, monthEnd,
    staffName: target?.name ?? me.name,
    showroomScope: me.showroom_id ? "showroom" : "company",
    showroomTotal: s.total, showroomCount: s.count,
    showroomProducts: s.products, showroomService: s.service, showroomKpi: s.kpi,
    personalTotal: p.total, personalCount: p.count,
    personalProducts: p.products, personalService: p.service, personalKpi: p.kpi,
    ...(team && t ? {
      teamName: team.name, teamTotal: t.total, teamCount: t.count,
      teamProducts: t.products, teamService: t.service, teamKpi: t.kpi,
    } : {}),
    ...(kpiUnavailable ? { kpiUnavailable: true } : {}),
    reports,
    place, places,
  });
});

// ── AUTHED: exchange a POS session for a desktop web session ────────────────
// SSO handoff: the POS opens ERP pages in a new tab with a fresh desktop session
// for the same user (https://erp.houzscentury.com/#sso=<token>&next=<path>). The
// minted session carries no origin, so it follows the ERP's rules
// (owner ruling 2026-08-16). Security audit ERP-01 (2026-12-15): a session from the PIN door
// (origin 'pos') or any other confined door is never exchanged; only a session
// signed in with email and password (and 2FA) may open the ERP this way.
pos.post("/exchange-web-session", auth, async (c) => {
  const uid = c.get("user")?.id;
  if (uid == null) return c.json({ error: "not_authenticated" }, 401);
  if (c.get("sessionOrigin")) {
    return c.json({ error: "pos_session_not_exchangeable", message: "Sign in to Houzs ERP with your email and password to open it." }, 403);
  }
  if (c.get("user")?.impersonator) return c.json(IMPERSONATION_REFUSAL, 403);
  const token = await createSession(c.env, Number(uid));
  return c.json({ token, userId: Number(uid) });
});

export default pos;
