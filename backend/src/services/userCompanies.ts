import type { Env } from "../types";
import { FRESH_READ } from "../scm/lib/pgrest-sql";

/** A company as the session pass names it. */
export interface PassCompany {
  id: number;
  code: string;
}

/** Of the active companies, the ones a person may act in: the granted ones, or the only one there is, which needs no grant. */
export function companiesFor<T extends { id: number }>(activeCompanies: T[], grantedIds: readonly number[]): T[] {
  return activeCompanies.length > 1 ? activeCompanies.filter(({ id }) => grantedIds.includes(id)) : activeCompanies;
}

/** The active companies `userId` may act in, by id. Throws when they cannot be read. Never from the
 *  Hyperdrive cache: a pass keeps the answer for hours, so it must be the one saved last. */
export async function companiesOfUser(env: Env, userId: number): Promise<PassCompany[]> {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.code, uc.company_id AS granted_id
       FROM companies c
       LEFT JOIN user_companies uc ON uc.company_id = c.id AND uc.user_id = ?
      WHERE ${FRESH_READ} AND c.is_active = 1
      ORDER BY c.id`,
  )
    .bind(userId)
    .all<{ id: number | string; code: string; granted_id: number | string | null }>();
  const active = results.map(({ id, code }) => ({ id: Number(id), code }));
  const grantedIds = results.flatMap(({ granted_id: granted }) => (granted === null ? [] : [Number(granted)]));
  return companiesFor(active, grantedIds);
}
