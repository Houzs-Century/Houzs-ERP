import type { Env } from "../types";
import { isFleetPosition, isWarehouseCrewPosition, positionGrantsWildcard, resolvePositionPolicy } from "./positionPolicy";
import { validatePolicyRow, type PositionDuty, type PositionPolicyRow, type RestrictedProfile } from "./positionPolicyRows";

const RESTRICTED_BY_NAME: Readonly<Record<string, RestrictedProfile>> = {
  driver: "driver_helper",
  helper: "driver_helper",
  "outsource transporter": "driver_helper",
  storekeeper: "storekeeper",
  "storekeeper supervisor": "storekeeper_supervisor",
  "calendar viewer": "calendar_viewer",
};

function dutyFor(name: string): PositionDuty {
  if (name === "finance manager") return "finance";
  if (name === "driver") return "driver";
  if (name === "helper") return "helper";
  if (name === "storekeeper" || isWarehouseCrewPosition(name)) return "warehouse";
  if (name === "purchasing" || name === "procurement/purchasing") return "purchasing";
  if (name === "logistic" || name === "logistics") return "logistic";
  return "other";
}

/** The row that says what the name and department say on the day a position is made, so a later rename of
 *  either one changes nobody's access. */
export function policyForNewPosition(positionId: number, positionName: string, departmentName: string | null): PositionPolicyRow | null {
  const name = positionName.toLowerCase().replace(/\s+/g, " ").trim();
  const resolved = resolvePositionPolicy({ position_name: positionName, department_name: departmentName });
  const cohort = positionGrantsWildcard(positionName) ? "god" : resolved.cohort;
  const profile =
    cohort === "restricted"
      ? (RESTRICTED_BY_NAME[name] ?? (isWarehouseCrewPosition(name) ? "storekeeper" : null))
      : cohort === "sales"
        ? /\bsales director\b/.test(name) ? "director" : "rep"
        : null;
  const full = cohort === "full";
  const checked = validatePolicyRow(positionId, {
    cohort,
    profile,
    can_move_money: full && resolved.flags.canMoveMoney,
    can_write_config: full && resolved.flags.canWriteConfig,
    is_fleet: cohort === "restricted" && isFleetPosition(positionName),
    duty: dutyFor(name),
  });
  return checked.ok ? checked.row : null;
}

export async function createPositionPolicy(env: Env, positionId: number, positionName: string, departmentId: number | null): Promise<void> {
  const department = departmentId
    ? await env.DB.prepare("SELECT name FROM departments WHERE id = ?").bind(departmentId).first<{ name: string }>()
    : null;
  const row = policyForNewPosition(positionId, positionName, department?.name ?? null);
  if (!row) return;
  await env.DB.prepare(
    `INSERT INTO position_policy (position_id, cohort, profile, can_move_money, can_write_config, is_fleet, duty)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (position_id) DO NOTHING`,
  )
    .bind(row.position_id, row.cohort, row.profile, row.can_move_money ? 1 : 0, row.can_write_config ? 1 : 0, row.is_fleet ? 1 : 0, row.duty)
    .run();
}
