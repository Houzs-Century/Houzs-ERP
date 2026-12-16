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
 * Functions a READ ONLY transaction still allows that act outside it: session advisory locks outlive the
 * rollback, another session can be cancelled or ended, a notice can be sent, the config reloaded, files and
 * other databases read. The query_to_* / table_to_* / schema_to_* / database_to_* / cursor_to_* and *_to_xml* functions run SQL built
 * from strings, so a name split across a concatenation would get past the list; U& identifiers and strings spell
 * a name in escapes. ts_stat and ts_rewrite run a query given as text too (round-2 review 2026-12-17). The core
 * set is every PG16 function whose C code runs a query from its text argument through SPI (pg_proc on PG16:
 * query_to_xml*, cursor_to_xml*, ts_stat, ts_rewrite; table_to_xml, schema_to_xml and database_to_xml build
 * theirs), plus pg_logical_emit_message (writes WAL in a read-only transaction) and the extension functions that
 * run text SQL or reach the network (tablefunc crosstab / connectby, dblink, http, pg_net's net.http_*).
 * All are refused in the text before it reaches Postgres (review 2026-12-17). A dedicated
 * read-only database role (SET LOCAL ROLE) would be stronger; there is none yet, which is an IT task.
 */
export const SQL_READ_REFUSED = /\b(pg_(try_)?advisory\w*|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_notify|pg_read_(binary_)?file|pg_ls_\w+|pg_stat_file|lo_\w+|dblink\w*|set_config|\w*_to_xml\w*|(query|table|schema|database|cursor)_to_\w+|ts_stat|ts_rewrite|pg_logical_\w+|crosstab\w*|connectby|http_\w+|http(?=\s*\())\b|(^|[^\w$])u&/i;

/** Thrown for a SQL text that names a refused function. */
export class SqlReadRefused extends Error {}

/**
 * Runs one query in a READ ONLY transaction (Postgres refuses any write, a data-modifying CTE and SET TRANSACTION
 * READ WRITE), with a statement_timeout, at most SQL_READ_MAX_ROWS rows, and always rolls back. The text is wrapped
 * as a sub-select with the row cap as a bound parameter, so it always goes over the extended protocol: one
 * statement only, no `; COMMIT; ...`.
 */
export async function sqlReadOnly(sql: Sql, text: string, params: readonly unknown[] = [], timeoutMs = SQL_READ_TIMEOUT_MS): Promise<SqlRow[]> {
  const refused = SQL_READ_REFUSED.exec(text);
  if (refused) throw new SqlReadRefused(`sqlRead refuses ${refused[0].trim()}: it acts outside the read-only transaction or hides what it calls.`);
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
