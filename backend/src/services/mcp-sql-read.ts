import type { Sql } from "postgres";

/** One row of a read-only query. */
export type SqlRow = Record<string, unknown>;

/** A read-only query a proactive or quality tool runs. Its SQL is written in the tool's code, never by the model. */
export type SqlRead = (text: string, params?: readonly unknown[]) => Promise<SqlRow[]>;

/** How long one read may run before Postgres cancels it. */
export const SQL_READ_TIMEOUT_MS = 3000;

/** The most rows one read returns. */
export const SQL_READ_MAX_ROWS = 500;

const ROLLED_BACK = Symbol("rolled back");

/**
 * Runs one query in a READ ONLY transaction (Postgres refuses any write, a data-modifying CTE and SET TRANSACTION
 * READ WRITE), with a statement_timeout, at most SQL_READ_MAX_ROWS rows, and always rolls back. The text is wrapped
 * as a sub-select with the row cap as a bound parameter, so it always goes over the extended protocol: one
 * statement only, no `; COMMIT; ...`.
 */
export async function sqlReadOnly(sql: Sql, text: string, params: readonly unknown[] = [], timeoutMs = SQL_READ_TIMEOUT_MS): Promise<SqlRow[]> {
  const body = text.trim().replace(/;+\s*$/, "");
  const wrapped = `SELECT * FROM (${body}) AS sql_read LIMIT $${params.length + 1}`;
  let rows: SqlRow[] = [];
  try {
    await sql.begin("read only", async (tx) => {
      await tx.unsafe(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(timeoutMs))}`);
      rows = [...(await tx.unsafe(wrapped, [...params, SQL_READ_MAX_ROWS] as unknown as Parameters<typeof tx.unsafe>[1]))] as SqlRow[];
      throw ROLLED_BACK;
    });
  } catch (e) {
    if (e !== ROLLED_BACK) throw e;
  }
  return rows;
}
