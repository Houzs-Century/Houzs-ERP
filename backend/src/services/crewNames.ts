import type { Env } from "../types";

/** Lowercased, trimmed, blanks and repeats dropped. */
export function crewNameKeys(names: ReadonlyArray<string | null | undefined>): string[] {
  return [...new Set(names.map((n) => (n ?? "").trim().toLowerCase()).filter(Boolean))];
}

/**
 * Every name a project crew may carry for this login: the login's own name plus
 * the short and full name of its Fleet driver / helper rows. The crew editor
 * stores names only, and Fleet shows the short name, so matching the login name
 * alone hides the job from its own crew.
 */
export async function crewNamesOfUser(env: Env, userId: number | null, userName: string | null): Promise<string[]> {
  if (!userId) return crewNameKeys([userName]);
  // company-scope: the login's OWN fleet rows by user_id, whichever company holds them; crews are shared across companies.
  const fleet = await env.DB.prepare(
    `SELECT name, full_name FROM scm.drivers WHERE user_id = ?
     UNION ALL
     SELECT name, full_name FROM scm.helpers WHERE user_id = ?`,
  )
    .bind(userId, userId)
    .all<{ name: string | null; full_name: string | null }>();
  return crewNameKeys([userName, ...fleet.results.flatMap((r) => [r.name, r.full_name])]);
}

/** Whether a setup_crew / dismantle_crew JSON names one of these people, as an exact quoted name. */
export function crewJsonNames(json: string | null, crewNames: readonly string[]): boolean {
  const text = (json ?? "").toLowerCase();
  return crewNames.some((n) => text.includes(`"${n}"`));
}

/** crewJsonNames as SQL arms (`?` placeholders) over projects aliased `p`. */
export function crewNameSqlArms(crewNames: readonly string[]): { arms: string[]; binds: string[] } {
  return {
    arms: crewNames.flatMap(() => ["lower(COALESCE(p.setup_crew,'')) LIKE ?", "lower(COALESCE(p.dismantle_crew,'')) LIKE ?"]),
    binds: crewNames.flatMap((n) => [`%"${n}"%`, `%"${n}"%`]),
  };
}
