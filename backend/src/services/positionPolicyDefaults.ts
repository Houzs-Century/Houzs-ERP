import type { Env } from "../types";
import { defaultPolicyRow } from "./positionPolicy";
import type { PositionPolicyRow } from "./positionPolicyRows";

/**
 * Every Title carries a `position_policy` row (security audit re-review N1,
 * 2026-12-15). These helpers compute the default row a Title gets (what its
 * name and departments resolve to, `defaultPolicyRow`) and write a row.
 */

/** Department names that decide a Title's default cohort: its own and every holder's. */
export async function titleDepartmentNames(env: Env, positionId: number, ownDepartmentName: string | null): Promise<Array<string | null>> {
  const rows = await env.DB.prepare(
    `SELECT DISTINCT d.name AS name FROM users u JOIN departments d ON d.id = u.department_id WHERE u.position_id = ?`,
  )
    .bind(positionId)
    .all<{ name: string | null }>();
  return [ownDepartmentName, ...(rows.results ?? []).map((r) => r.name)];
}

/** Department names of every Title's holders, by position id (one read for a list). */
export async function holderDepartmentNames(env: Env): Promise<Map<number, Array<string | null>>> {
  const rows = await env.DB.prepare(
    `SELECT DISTINCT u.position_id AS position_id, d.name AS name
       FROM users u JOIN departments d ON d.id = u.department_id
      WHERE u.position_id IS NOT NULL`,
  ).all<{ position_id: number; name: string | null }>();
  const out = new Map<number, Array<string | null>>();
  for (const r of rows.results ?? []) {
    const id = Number(r.position_id);
    out.set(id, [...(out.get(id) ?? []), r.name]);
  }
  return out;
}

export async function loadDefaultPolicyRow(env: Env, positionId: number, name: string | null, ownDepartmentName: string | null): Promise<PositionPolicyRow> {
  return defaultPolicyRow(positionId, name, await titleDepartmentNames(env, positionId, ownDepartmentName));
}

export function samePolicy(a: PositionPolicyRow, b: PositionPolicyRow): boolean {
  return a.cohort === b.cohort && (a.profile ?? null) === (b.profile ?? null) && a.can_move_money === b.can_move_money
    && a.can_write_config === b.can_write_config && a.is_fleet === b.is_fleet && a.duty === b.duty;
}

export async function writePolicyRow(env: Env, row: PositionPolicyRow, updatedBy: number | null): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO position_policy (position_id, cohort, profile, can_move_money, can_write_config, is_fleet, duty, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (position_id) DO UPDATE SET
       cohort = excluded.cohort,
       profile = excluded.profile,
       can_move_money = excluded.can_move_money,
       can_write_config = excluded.can_write_config,
       is_fleet = excluded.is_fleet,
       duty = excluded.duty,
       updated_by = excluded.updated_by,
       updated_at = CURRENT_TIMESTAMP`,
  )
    .bind(row.position_id, row.cohort, row.profile, row.can_move_money ? 1 : 0, row.can_write_config ? 1 : 0, row.is_fleet ? 1 : 0, row.duty, updatedBy)
    .run();
}
