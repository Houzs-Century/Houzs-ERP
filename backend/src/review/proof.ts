import { getSql } from "../db/pg";
import type { ReviewBindings } from "./env";

export const REVIEW_LOGIN = "review_app";
/** One row, one column `id`. The copy's build creates it in `public` and lets `service_role` read it. */
export const MARKER_TABLE = "review_copy_marker";
/** Schemas holding earlier content start with this. */
export const ARCHIVE_PREFIX = "archive_";
const SHUT_OUT = [REVIEW_LOGIN, "service_role", "anon", "authenticated", "authenticator"];
const REST_TIMEOUT_MS = 5000;

/** The review account, so its own record can be held still. */
export type ReviewAccount = { id: number; roleId: number | null; positionId: number | null; departmentId: number | null };
export type Proof = { account: ReviewAccount; problems: [] } | { account: null; problems: string[] };

/** Runs one statement and hands back its rows. */
export type Query = (sql: string, params: string[]) => Promise<Record<string, unknown>[]>;

const refused = (...problems: string[]): Proof => ({ account: null, problems });
const idOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Proves the database login, then that the REST API reaches the same database. */
export async function proveDatabase(query: Query, restMarker: () => Promise<string>, email: string): Promise<Proof> {
  const me = (await query(
    `SELECT current_user::text AS who,
            (SELECT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)::int
               FROM pg_roles WHERE rolname = current_user) AS powerful,
            (SELECT count(*)::int FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
              WHERE r.rolname = current_user) AS memberships`,
    [],
  )).at(0);
  if (me?.who !== REVIEW_LOGIN) return refused(`the database login is not ${REVIEW_LOGIN}`);
  if (Number(me.powerful) !== 0) return refused("the database login is a powerful role");
  if (Number(me.memberships) !== 0) return refused("the database login is a member of another role");

  const open = await query(
    `SELECT r.rolname::text AS role FROM pg_roles r CROSS JOIN pg_namespace n
      WHERE r.rolname IN (${SHUT_OUT.map((name) => `'${name}'`).join(", ")})
        AND starts_with(n.nspname::text, '${ARCHIVE_PREFIX}')
        AND has_schema_privilege(r.oid, n.oid, 'USAGE')`,
    [],
  );
  if (open.length) return refused(`earlier content is open to ${[...new Set(open.map((r) => String(r.role)))].join(", ")}`);

  const marks = await query(`SELECT id::text AS id FROM public.${MARKER_TABLE} LIMIT 2`, []);
  const mark = marks.length === 1 ? String(marks[0]?.id ?? "") : "";
  if (!mark) return refused("the review marker is missing");
  if ((await restMarker()) !== mark) return refused("the REST API does not reach the same database");

  const account = (await query(
    `SELECT id, role_id, position_id, department_id FROM public.users WHERE lower(email) = $1`,
    [email.trim().toLowerCase()],
  )).at(0);
  if (!account) return refused("the review account is not in the copy");
  return {
    problems: [],
    account: {
      id: Number(account.id),
      roleId: idOrNull(account.role_id),
      positionId: idOrNull(account.position_id),
      departmentId: idOrNull(account.department_id),
    },
  };
}

async function restMarkerOf(url: string, key: string): Promise<string> {
  const res = await fetch(`${url}/rest/v1/${MARKER_TABLE}?select=id&limit=2`, {
    headers: { apikey: key, authorization: `Bearer ${key}`, "accept-profile": "public" },
    signal: AbortSignal.timeout(REST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`the REST API answered ${res.status}`);
  const rows = (await res.json()) as Array<{ id?: unknown }>;
  return rows.length === 1 ? String(rows[0]?.id ?? "") : "";
}

export async function readProof(env: ReviewBindings): Promise<Proof> {
  const sql = getSql(env.HYPERDRIVE?.connectionString ?? "");
  try {
    return await proveDatabase(
      async (text, params) => (await sql.unsafe(text, params)) as unknown as Record<string, unknown>[],
      () => restMarkerOf(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY),
      env.STORE_REVIEW_COPY_EMAIL ?? "",
    );
  } finally {
    await sql.end({ timeout: 1 }).catch(() => {});
  }
}
