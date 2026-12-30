import { getSql } from "../db/pg";
import type { ReviewBindings } from "./env";

export const REVIEW_LOGIN = "review_app";
/** Exactly one row, `id` and `archive_schema`. The copy's build creates it in `public` and lets `service_role` read it. */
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

/** No archive schema at all would pass the open-archive check, so the one the marker records has to exist. Proves the database login, then that the REST API reaches the same database. */
export async function proveDatabase(query: Query, restMarker: () => Promise<Marker | null>, email: string): Promise<Proof> {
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

  const mark = markerOf(await query(`SELECT id::text AS id, archive_schema::text AS archive_schema FROM public.${MARKER_TABLE} LIMIT 2`, []));
  if (!mark) return refused("the review marker is missing");
  const archived = mark.archive.startsWith(ARCHIVE_PREFIX)
    ? await query(`SELECT 1 AS found FROM pg_namespace WHERE nspname = $1`, [mark.archive])
    : [];
  if (!archived.length) return refused("the schema holding the earlier content is not there");
  const rest = await restMarker();
  if (rest?.id !== mark.id || rest.archive !== mark.archive) return refused("the REST API does not reach the same database");

  const account = (await query(
    `SELECT id, role_id, position_id, department_id FROM public.users WHERE lower(email) = $1`,
    [email.trim().toLowerCase()],
  )).at(0);
  if (!account) return refused("the review account is not in the copy");
  const held = await query(
    `SELECT 1 AS held FROM public.review_copy_guard g
      WHERE g.user_id = $1::int AND EXISTS (SELECT 1 FROM pg_trigger t
             WHERE t.tgrelid = 'public.users'::regclass AND t.tgname = 'review_copy_guard' AND t.tgenabled <> 'D')`,
    [String(account.id)],
  );
  if (!held.length) return refused("the database does not hold the review account still");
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

type Marker = { id: string; archive: string };

function markerOf(rows: ReadonlyArray<Record<string, unknown>>): Marker | null {
  const row = rows.length === 1 ? rows[0] : undefined;
  const id = String(row?.id ?? "");
  const archive = String(row?.archive_schema ?? "");
  return id && archive ? { id, archive } : null;
}

async function restMarkerOf(url: string, key: string): Promise<Marker | null> {
  const res = await fetch(`${url}/rest/v1/${MARKER_TABLE}?select=id,archive_schema&limit=2`, {
    headers: { apikey: key, authorization: `Bearer ${key}`, "accept-profile": "public" },
    signal: AbortSignal.timeout(REST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`the REST API answered ${res.status}`);
  return markerOf((await res.json()) as Array<Record<string, unknown>>);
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
    await sql.end({ timeout: 1 }).catch((err: unknown) => {
        console.warn("[review] a database connection did not close:", err instanceof Error ? err.message : String(err));
      });
  }
}
