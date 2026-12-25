import type { Context } from "hono";
import type { Env } from "../types";

export type PersonName = { id: number; name: string; department_name: string | null };

export async function loadPeopleNames(
  c: Context<{ Bindings: Env }>,
  companyIds: number[] | undefined,
): Promise<PersonName[]> {
  if (companyIds?.length === 0) return [];
  const grantRequired = companyIds !== undefined && (c.get("companies")?.length ?? 0) > 1;
  const grant = grantRequired
    ? ` AND EXISTS (SELECT 1 FROM user_companies uc WHERE uc.user_id = u.id AND uc.company_id IN (${companyIds.map(() => "?").join(", ")}))`
    : "";
  const res = await c.env.DB.prepare(
    `SELECT u.id, u.name, d.name AS department_name
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id
       LEFT JOIN positions p ON p.id = u.position_id
      WHERE u.status = 'active'
        AND COALESCE(TRIM(u.name), '') <> ''
        AND LOWER(COALESCE(p.slug, '')) NOT LIKE '%outsource%'
        AND LOWER(COALESCE(p.name, '')) NOT LIKE '%outsource%'${grant}
      ORDER BY LOWER(u.name), u.id`,
  )
    .bind(...(grantRequired ? companyIds : []))
    .all<{ id: number; name: string; department_name?: string | null; departmentName?: string | null }>();
  return res.results.map((r) => ({
    id: Number(r.id),
    name: r.name,
    department_name: r.departmentName ?? r.department_name ?? null,
  }));
}
