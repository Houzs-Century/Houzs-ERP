import { Hono } from "hono";
import type { Env } from "../types";
import { allowedCompanyIds } from "../scm/lib/companyScope";
import { getDb, type DB } from "../db/client";
import { crewNamesOfUser } from "../services/crewNames";
import {
  project_activity,
  project_reads,
  projects,
  users,
} from "../db/schema";
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { hiddenActivityActions, visibleProjectActivity } from "./lib/project-activity-visibility";

const app = new Hono<{ Bindings: Env }>();

export const UNREAD_WINDOW_DAYS = 30;
const STATEMENT_TIMEOUT = sql`SET LOCAL statement_timeout = '10s'`;

/** The window's first day as YYYY-MM-DD. created_at is TEXT holding either
 *  "YYYY-MM-DD HH:MM:SS" or ISO; a bare date compares correctly against both. */
export function unreadWindowStart(now: number, days: number = UNREAD_WINDOW_DAYS): string {
  return new Date(now - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Same shape as the created_at default: unread is a TEXT compare, and " " sorts below "T". */
export function readMarkStamp(now: number): string {
  return new Date(now).toISOString().slice(0, 19) + "Z";
}

/** The project desk: a role that names this hears about every project. `*` alone does not. */
export const PROJECT_DESK_PERMISSION = "projects.manage";

/**
 * Which projects may ALERT this person (bell number, pop-up, list dots): the
 * ones they are on (PIC, sales attending, setup / dismantle driver or helper,
 * checklist item owner), or all of them for the project desk (`null`: no
 * narrowing). Looking is not narrowed; only the alert is.
 */
export function alertProjectsCondition(user: {
  id: number;
  crewNames: readonly string[];
  permissions: ReadonlyArray<string>;
}): SQL | null {
  if (user.permissions.includes(PROJECT_DESK_PERMISSION)) return null;
  const byName = sql.join(user.crewNames.map((crew) =>
    sql` OR lower(COALESCE(setup_crew, '')) LIKE ${`%"${crew}"%`} OR lower(COALESCE(dismantle_crew, '')) LIKE ${`%"${crew}"%`}`), sql``);
  // company-scope: only narrows `projects`, which every caller has already held to the companies this person may open.
  return sql`${projects.id} IN (
    SELECT id FROM projects
     WHERE pic_id = ${user.id}
        OR setup_driver_user_id = ${user.id} OR dismantle_driver_user_id = ${user.id}
        OR setup_helper_1_id = ${user.id} OR setup_helper_2_id = ${user.id}
        OR dismantle_helper_1_id = ${user.id} OR dismantle_helper_2_id = ${user.id}${byName}
    UNION
    SELECT psa.project_id FROM project_sales_attendees psa
      JOIN sales_reps sr ON sr.id = psa.sales_rep_id
     WHERE sr.user_id = ${user.id}
    UNION
    SELECT project_id FROM project_checklist WHERE owner_user_id = ${user.id}
  )`;
}

/** The names {@link alertProjectsCondition} matches; the project desk hears every project, so it needs none. */
export async function alertCrewNames(env: Env, user: { id: number; name: string | null; permissions: ReadonlyArray<string> }): Promise<string[]> {
  return user.permissions.includes(PROJECT_DESK_PERMISSION) ? [] : crewNamesOfUser(env, user.id, user.name);
}

/** The ids behind {@link alertProjectsCondition}; `null` = every project. */
export async function alertProjectIds(env: Env, user: Parameters<typeof alertCrewNames>[1], companies: number[] | undefined): Promise<number[] | null> {
  const on = alertProjectsCondition({ id: user.id, permissions: user.permissions, crewNames: await alertCrewNames(env, user) });
  if (on === null) return null;
  const rows = await getDb(env).select({ id: projects.id }).from(projects)
    .where(and(isNull(projects.archived_at), companies ? (companies.length > 0 ? inArray(projects.company_id, companies) : sql`1=0`) : undefined, on));
  return rows.map((r) => r.id);
}

function isStatementTimeout(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  return e?.code === "57014" || /statement timeout/i.test(String(e?.message ?? ""));
}

/**
 * GET /api/notifications
 * Aggregated activity feed for the current user's scoped projects +
 * an `unread_by_project` map the frontend uses to paint dots on the
 * Projects list.
 *
 * Query params:
 *   limit      — max feed items (default 20, max 100)
 *   offset     — pagination offset (default 0)
 *   since      — ISO timestamp; only items strictly newer than this.
 *                Independent of unread filter.
 *   unread     — "1" to filter to rows strictly newer than the
 *                caller's last_read_at for that project. Used by the
 *                bell; the /notifications page calls without it to
 *                see history.
 *
 * Access: ANY authenticated user. The notification bell/badge is
 * personal data (the caller's own company project activity + their own
 * Houzs Points snapshot) and must never 403 — a Sales user who lacks the
 * `projects.read` matrix permission still has a bell. The PIC/brand
 * row-level ACL was removed (owner decision 2026-08-19), so the feed now
 * covers every project in the caller's allowed companies; company scope
 * (below) is the only remaining boundary on what may be READ. What ALERTS
 * (`unread=1`, `unread_by_project`, `total_unread`) is narrowed further by
 * alertProjectsCondition.
 */
app.get("/", async (c) => {
  const user = c.get("user");
  const limit = Math.min(parseInt(c.req.query("limit") || "20", 10), 100);
  const offset = Math.max(parseInt(c.req.query("offset") || "0", 10), 0);
  const since = c.req.query("since") || null;
  const unreadOnly = c.req.query("unread") === "1";

  const db = getDb(c.env);
  const windowStart = unreadWindowStart(Date.now());
  const bounded = <T>(run: (q: DB) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.execute(STATEMENT_TIMEOUT);
      return run(tx as unknown as DB);
    });

  const scopeConds: SQL[] = [];
  const allowedCo = allowedCompanyIds(c);
  if (allowedCo !== undefined) {
    scopeConds.push(
      allowedCo.length > 0 ? inArray(projects.company_id, allowedCo) : sql`1=0`,
    );
  }

  const hiddenActions = hiddenActivityActions(user);
  if (hiddenActions.length > 0) scopeConds.push(notInArray(project_activity.action, hiddenActions));

  const feedConds = [
    isNull(projects.archived_at),
    isNull(project_activity.archived_at),
    or(
      isNull(project_activity.user_id),
      ne(project_activity.user_id, user.id)
    )!,
    ...scopeConds,
  ];
  const mineCond = alertProjectsCondition({ id: user.id, permissions: user.permissions, crewNames: await alertCrewNames(c.env, user) });
  const alertConds: SQL[] = mineCond ? [mineCond] : [];

  if (since) feedConds.push(gt(project_activity.created_at, since));
  if (unreadOnly) {
    feedConds.push(
      ...alertConds,
      gte(project_activity.created_at, windowStart),
      sql`${project_activity.created_at} > COALESCE(${project_reads.last_read_at}, '1970-01-01')`
    );
  }

  const feedRead = (q: DB) => {
    let feedQ = q
      .select({
        id: project_activity.id,
        project_id: project_activity.project_id,
        action: project_activity.action,
        from_value: project_activity.from_value,
        to_value: project_activity.to_value,
        note: project_activity.note,
        created_at: project_activity.created_at,
        user_id: project_activity.user_id,
        user_name: users.name,
        user_email: users.email,
        user_profile_pic_r2_key: users.profile_pic_r2_key,
        project_code: projects.code,
        project_name: projects.name,
        brand: projects.brand,
      })
      .from(project_activity)
      .innerJoin(projects, eq(projects.id, project_activity.project_id))
      .leftJoin(users, eq(users.id, project_activity.user_id))
      .$dynamic();

    if (unreadOnly) {
      feedQ = feedQ.leftJoin(
        project_reads,
        and(
          eq(project_reads.project_id, projects.id),
          eq(project_reads.user_id, user.id)
        )!
      );
    }

    return feedQ
      .where(and(...feedConds))
      .orderBy(desc(project_activity.created_at), desc(project_activity.id))
      .limit(limit + 1)
      .offset(offset);
  };

  const unreadRead = (q: DB) => q
    .select({
      project_id: projects.id,
      unread_count: sql<number>`COUNT(*)`,
    })
    .from(projects)
    .innerJoin(project_activity, eq(project_activity.project_id, projects.id))
    .leftJoin(
      project_reads,
      and(
        eq(project_reads.project_id, projects.id),
        eq(project_reads.user_id, user.id)
      )!
    )
    .where(
      and(
        isNull(projects.archived_at),
        isNull(project_activity.archived_at),
        or(
          isNull(project_activity.user_id),
          ne(project_activity.user_id, user.id)
        )!,
        gte(project_activity.created_at, windowStart),
        sql`${project_activity.created_at} > COALESCE(${project_reads.last_read_at}, '1970-01-01')`,
        ...scopeConds,
        ...alertConds
      )
    )
    .groupBy(projects.id)
    .having(sql`COUNT(*) > 0`);

  let rawRows: Awaited<ReturnType<typeof feedRead>>;
  let unreadRows: Awaited<ReturnType<typeof unreadRead>>;
  try {
    [rawRows, unreadRows] = await Promise.all([bounded(feedRead), bounded(unreadRead)]);
  } catch (err) {
    if (!isStatementTimeout(err)) throw err;
    console.error("[notifications] read hit the statement timeout", { userId: user.id });
    return c.json({ error: "notifications_timeout" }, 504);
  }

  const hasMore = rawRows.length > limit;
  const trimmedRows = hasMore ? rawRows.slice(0, limit) : rawRows;

  const unread_by_project: Record<number, number> = {};
  let total_unread = 0;
  for (const r of unreadRows) {
    unread_by_project[r.project_id] = r.unread_count;
    total_unread += r.unread_count;
  }

  const me = await db
    .select({
      points_balance: users.points_balance,
      gifting_balance: users.gifting_balance,
      current_streak: users.current_streak,
    })
    .from(users)
    .where(eq(users.id, user.id))
    .then((r) => r[0]);

  return c.json({
    feed: await visibleProjectActivity(c.env, user, trimmedRows, (row) => row.project_id),
    unread_by_project,
    total_unread,
    has_more: hasMore,
    points_balance: me?.points_balance ?? 0,
    gifting_balance: me?.gifting_balance ?? 0,
    current_streak: me?.current_streak ?? 0,
  });
});

export default app;
