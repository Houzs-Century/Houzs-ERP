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
export const SQL_READ_REFUSED = /\b(pg_(try_)?advisory\w*|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_notify|pg_read_(binary_)?file|pg_ls_\w+|pg_stat_file|lo_\w+|dblink\w*|set_config|\w*_to_xml\w*|(query|table|schema|database|cursor)_to_\w+|ts_stat|ts_rewrite|pg_logical_\w+|pg_(create|drop|copy)_\w*replication_slot|pg_replication_\w+|crosstab\w*|connectby|http_\w+|http(?=\s*\())\b|(^|[^\w$])u&/i;

/**
 * The only names sqlRead SQL may follow with "(" (round-3 review 2026-12-17): SQL keywords that take a
 * parenthesis, type names with a length or precision, and plain aggregate, window, date, number, string, JSON and
 * array functions. Every other call is refused, so a function nobody listed (a replication slot, a string-SQL
 * runner, an extension) never runs, whatever its name. Quoted names must match exactly; schema-qualified calls,
 * comments, dollar quoting, E'' / U& escapes and a quoted name that is not plain lowercase are refused.
 * Limitation (round-5 review 2026-12-17): attribute notation `t.fn` calls fn(t) with no parenthesis, so the scan
 * cannot see it. It reaches only one-argument functions whose argument accepts a row (record, "any", anyelement,
 * anynonarray, anycompatible); tests-pg/mcpSqlRead.pg.test.ts fails if any of those is volatile, and the READ ONLY
 * transaction still refuses every write. The scan also assumes standard_conforming_strings = on, which sqlReadOnly
 * checks before it runs the query.
 */
export const SQL_READ_CALLS: ReadonlySet<string> = new Set([
  "select", "from", "where", "and", "or", "not", "in", "exists", "any", "all", "some", "as", "on", "using", "join", "lateral",
  "values", "over", "filter", "within", "partition", "by", "having", "then", "else", "when", "case", "is", "distinct", "between",
  "like", "ilike", "union", "except", "intersect", "limit", "offset", "with", "row", "array", "cast", "coalesce", "nullif",
  "greatest", "least", "extract", "position", "substring", "overlay", "trim", "interval",
  "numeric", "decimal", "varchar", "char", "character", "timestamp", "timestamptz", "time", "bit",
  "count", "sum", "min", "max", "avg", "bool_and", "bool_or", "every", "string_agg", "array_agg", "json_agg", "jsonb_agg",
  "json_object_agg", "jsonb_object_agg", "percentile_cont", "percentile_disc", "mode", "stddev", "variance",
  "row_number", "rank", "dense_rank", "ntile", "lag", "lead", "first_value", "last_value", "percent_rank", "cume_dist",
  "now", "date", "date_trunc", "date_part", "age", "to_char", "to_date", "to_timestamp", "make_date", "make_interval", "make_timestamp",
  "abs", "round", "floor", "ceil", "ceiling", "trunc", "mod", "power", "sqrt", "sign", "div",
  "lower", "upper", "length", "char_length", "btrim", "ltrim", "rtrim", "replace", "split_part", "concat", "concat_ws", "left",
  "right", "lpad", "rpad", "strpos", "initcap", "md5", "regexp_replace", "regexp_match", "starts_with",
  "json_build_object", "jsonb_build_object", "json_build_array", "jsonb_build_array", "jsonb_array_elements",
  "jsonb_array_elements_text", "jsonb_array_length", "jsonb_typeof", "jsonb_extract_path_text", "to_json", "to_jsonb",
  "unnest", "array_length", "cardinality", "array_position", "array_remove", "generate_series",
]);

const CALL = /(\.\s*)?("(?:[^"]|"")*"|[A-Za-z_][\w$]*)\s*\(/g;

/**
 * Why a sqlRead text is refused by the call allowlist, or null. One left-to-right pass: a double-quoted name is one
 * token and must be a plain lowercase name (no quote, `""` or other character inside, round-4 review 2026-12-17),
 * a string literal is skipped (nothing in it runs), and only then are calls read.
 */
export function sqlCallRefusal(text: string): string | null {
  let plain = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1] ?? "";
    if ((ch === "-" && next === "-") || (ch === "/" && next === "*")) return "a comment";
    if (ch === "$" && !/\d/.test(next)) return "dollar quoting";
    if (ch === '"') {
      const close = text.indexOf('"', i + 1);
      if (close < 0) return "an unclosed quoted name";
      const name = text.slice(i + 1, close);
      if (!/^[a-z_][a-z0-9_]*$/.test(name)) return "a quoted name that is not a plain lowercase name";
      plain += `"${name}"`;
      i = close;
      continue;
    }
    if (ch === "'") {
      if (/[eEuUbBxXnN&]$/.test(plain) && !/[\w$][eEuUbBxXnN]$/.test(plain)) return "an escaped or prefixed string";
      let j = i + 1;
      for (; j < text.length; j++) {
        if (text[j] === "'" && text[j + 1] === "'") j++;
        else if (text[j] === "'") break;
      }
      if (j >= text.length) return "an unclosed string";
      plain += "''";
      i = j;
      continue;
    }
    plain += ch;
  }
  for (const m of plain.matchAll(CALL)) {
    const raw = m[2] ?? "";
    if (m[1]) return `a schema-qualified call (${raw})`;
    const name = raw.startsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw.toLowerCase();
    if (!SQL_READ_CALLS.has(name)) return `${name}(...)`;
  }
  return null;
}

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
  const call = sqlCallRefusal(text);
  if (call) throw new SqlReadRefused(`sqlRead refuses ${call}: only the listed SQL functions may be called (SQL_READ_CALLS).`);
  const body = text.trim().replace(/;+\s*$/, "");
  const wrapped = `SELECT * FROM (${body}) AS sql_read LIMIT $${params.length + 1}`;
  let rows: SqlRow[] = [];
  try {
    await sql.begin("read only", async (tx) => {
      await tx.unsafe(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(timeoutMs))}`);
      const scs = await tx.unsafe("SELECT current_setting('standard_conforming_strings') AS v");
      if (String(scs[0]?.v ?? "") !== "on") throw new SqlReadRefused("sqlRead refuses to run: standard_conforming_strings is off, so a backslash in a string would end it early and the call scan would be wrong.");
      rows = [...(await tx.unsafe(wrapped, [...params, SQL_READ_MAX_ROWS] as unknown as Parameters<typeof tx.unsafe>[1]))] as SqlRow[];
      throw ROLLED_BACK;
    });
  } catch (e) {
    if (e !== ROLLED_BACK) throw e;
  }
  return rows;
}
