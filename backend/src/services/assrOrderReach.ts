import type { Env } from "../types";
import type { AuthUser } from "./auth";
import { assrCaseRowInScope, assrUnrestricted } from "./assrVisibility";
import { agentNamesForUserIds, subtreeUserIds } from "./orgScope";
import { hasPermission } from "./permissions";
import { isSalesUser } from "./pmsAccess";

export async function salesRepUserIds(env: Env, user: AuthUser | undefined): Promise<number[] | null> {
  if (!user || assrUnrestricted(user) || !isSalesUser(user)) return null;
  if (user.can_view_other_sales === true) return null;
  if (hasPermission(user.permissions, "scm.so.view_all")) return null;
  return subtreeUserIds(env, user.id);
}

export function repOrderSql(userIds: number[] | null, alias: string): string {
  if (userIds === null) return "";
  const list = userIds.filter((id) => Number.isInteger(id) && id > 0).join(",") || "NULL";
  return (
    ` AND (${alias}.open_to_all IS TRUE OR EXISTS (SELECT 1 FROM scm.staff st WHERE st.user_id IN (${list})` +
    ` AND (st.id = ${alias}.salesperson_id OR st.id = ANY(${alias}.access_staff_ids))))`
  );
}

const MIRROR_COLUMNS = "doc_no, ref, debtor_name, doc_date, sales_agent, 'HOUZS' AS company_code";
const MIRROR_MATCH =
  "LOWER(doc_no) LIKE ? OR LOWER(COALESCE(ref, '')) LIKE ? OR LOWER(COALESCE(debtor_name, '')) LIKE ?";
const WHOLE_NUMBER = /\d{3}/;

export async function searchMirrorOrders(
  env: Env,
  query: string,
  repIds: number[] | null,
): Promise<Array<Record<string, unknown>>> {
  const typed = query.toLowerCase();
  const pattern = `%${typed}%`;
  const read = async (columns: string, where: string, binds: string[]) => {
    const rows = await env.DB.prepare(
      `SELECT ${columns} FROM sales_orders WHERE ${where} ORDER BY doc_date DESC LIMIT 20`,
    )
      .bind(...binds)
      .all<Record<string, unknown>>();
    return rows.results;
  };
  if (repIds === null) return read(`phone, ${MIRROR_COLUMNS}`, MIRROR_MATCH, [pattern, pattern, pattern]);

  const names = await agentNamesForUserIds(env, repIds);
  const own = names.length
    ? await read(
        `phone, ${MIRROR_COLUMNS}`,
        `(${MIRROR_MATCH}) AND (${names.map(() => "LOWER(COALESCE(sales_agent, '')) LIKE ?").join(" OR ")})`,
        [pattern, pattern, pattern, ...names.map((name) => `%${name}%`)],
      )
    : [];
  const exact = WHOLE_NUMBER.test(typed)
    ? await read(MIRROR_COLUMNS, "LOWER(doc_no) = ? OR LOWER(COALESCE(ref, '')) = ?", [typed, typed])
    : [];
  return [...own, ...exact];
}

const WARNING_KEYS = new Set([
  "id", "assr_no", "assrNo", "doc_no", "docNo", "stage", "status",
  "complained_date", "complainedDate", "created_at", "createdAt",
]);

export function caseWarningOnly(row: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([key]) => WARNING_KEYS.has(key)));
}

/** The "a case is already open" warning reaches every asker. What a case says
 *  goes only to someone whose order list shows the order, or who may open the
 *  case itself. */
export async function openCasesForAsker<T extends { id: number }, W>(
  c: Parameters<typeof assrCaseRowInScope>[0],
  docNo: string,
  cases: T[],
  warningOnly: (found: T) => W,
): Promise<Array<T | W>> {
  const repIds = await salesRepUserIds(c.env, c.get("user") as AuthUser | undefined);
  if (repIds === null || !cases.length) return cases;
  const own = await c.env.DB.prepare(
    `SELECT 1 AS ok FROM scm."mfg_sales_orders" o WHERE LOWER(o.doc_no) = ?${repOrderSql(repIds, "o")} LIMIT 1`,
  )
    .bind(docNo.toLowerCase())
    .first();
  if (own) return cases;
  return Promise.all(cases.map(async (found) => ((await assrCaseRowInScope(c, found)) ? found : warningOnly(found))));
}
