import { first, int, str, strOrNull, type Db } from "./db";
import { isEmail, normEmail } from "./credentials";
import { issueLink, recordEvent } from "./session";

export interface ThreeplPerson {
  id: number;
  name: string;
  email: string;
  status: "active" | "disabled";
  hasPassword: boolean;
  lastLoginAt: string | null;
}

export interface ThreeplCompanyHead {
  id: string;
  name: string;
  companyId: number;
  active: boolean;
}

type Fail = { ok: false; status: 400 | 404 | 409; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The 3PL company, only when it belongs to one of the caller's companies (null = every company). */
export async function threeplHead(db: Db, threeplId: string, companyIds: number[] | null): Promise<ThreeplCompanyHead | null> {
  if (!UUID.test(threeplId)) return null;
  if (companyIds && companyIds.length === 0) return null;
  const r = first(await db.query(
    `SELECT id::text AS id, name, company_id, is_active FROM scm.threepl_companies
      WHERE id = $1::uuid AND ($2::text::jsonb IS NULL OR company_id IN (SELECT jsonb_array_elements_text($2::text::jsonb)::bigint))`,
    [threeplId, companyIds ? JSON.stringify(companyIds) : null],
  ));
  return r ? { id: str(r.id), name: str(r.name), companyId: int(r.company_id), active: r.is_active === true } : null;
}

export async function listPeople(db: Db, head: ThreeplCompanyHead): Promise<ThreeplPerson[]> {
  const rows = await db.query(
    `SELECT id, name, email, status, (password_hash IS NOT NULL) AS has_password,
            to_char(last_login_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_login_at
       FROM scm.threepl_users WHERE threepl_company_id = $1::uuid AND company_id = $2 ORDER BY status, name`,
    [head.id, head.companyId],
  );
  return rows.map((r) => ({
    id: int(r.id), name: str(r.name), email: str(r.email), status: r.status === "disabled" ? "disabled" : "active",
    hasPassword: r.has_password === true, lastLoginAt: strOrNull(r.last_login_at),
  }));
}

/** Add a person to the 3PL company and make their set-password link (three days). */
export async function invitePerson(
  db: Db, head: ThreeplCompanyHead, input: { name: unknown; email: unknown }, staffUserId: string | null,
): Promise<{ ok: true; person: ThreeplPerson; link: { token: string; expiresAt: string } } | Fail> {
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
  const email = normEmail(input.email);
  if (!name) return { ok: false, status: 400, error: "Enter the person's name." };
  if (!isEmail(email)) return { ok: false, status: 400, error: "Enter a valid email." };
  if (!head.active) return { ok: false, status: 409, error: "This 3PL company is inactive. Make it active first." };
  const taken = first(await db.query(`SELECT threepl_company_id::text AS t FROM scm.threepl_users WHERE email = $1`, [email]));
  if (taken) {
    return { ok: false, status: 409, error: str(taken.t) === head.id ? "This email is already in the list below." : "This email already signs in for another 3PL company." };
  }
  const made = first(await db.query(
    `INSERT INTO scm.threepl_users (company_id, threepl_company_id, name, email, created_by)
     VALUES ($1, $2::uuid, $3, $4, $5) RETURNING id`,
    [head.companyId, head.id, name, email, staffUserId],
  ));
  const id = int(made?.id);
  await recordEvent(db, { kind: "person_added", companyId: head.companyId, threeplId: head.id, userId: id, staffUserId, subject: email });
  const link = await issueLink(db, { userId: id, staffUserId, forgot: false });
  if (!link) return { ok: false, status: 409, error: "The person could not be added. Try again." };
  return {
    ok: true,
    person: { id, name, email, status: "active", hasPassword: false, lastLoginAt: null },
    link: { token: link.token, expiresAt: link.expiresAt },
  };
}

async function personOf(db: Db, head: ThreeplCompanyHead, userId: number): Promise<ThreeplPerson | null> {
  return (await listPeople(db, head)).find((p) => p.id === userId) ?? null;
}

/** A new set-password link for one of the company's people. */
export async function newLink(
  db: Db, head: ThreeplCompanyHead, userId: number, staffUserId: string | null,
): Promise<{ ok: true; person: ThreeplPerson; link: { token: string; expiresAt: string } } | Fail> {
  const person = await personOf(db, head, userId);
  if (!person) return { ok: false, status: 404, error: "Person not found." };
  if (person.status !== "active") return { ok: false, status: 409, error: "Enable this person first." };
  const link = await issueLink(db, { userId, staffUserId, forgot: false });
  if (!link) return { ok: false, status: 409, error: "Enable this person first." };
  return { ok: true, person, link: { token: link.token, expiresAt: link.expiresAt } };
}

/** Disable signs the person out at once; Enable lets them sign in again. */
export async function setPersonStatus(
  db: Db, head: ThreeplCompanyHead, userId: number, status: unknown, staffUserId: string | null,
): Promise<{ ok: true; person: ThreeplPerson } | Fail> {
  if (status !== "active" && status !== "disabled") return { ok: false, status: 400, error: "Choose Enable or Disable." };
  const person = await personOf(db, head, userId);
  if (!person) return { ok: false, status: 404, error: "Person not found." };
  await db.tx(async (tx) => {
    await tx.query(`UPDATE scm.threepl_users SET status = $3, updated_at = now() WHERE id = $1 AND company_id = $2`, [userId, head.companyId, status]);
    if (status === "disabled") {
      await tx.query(`DELETE FROM scm.threepl_sessions WHERE user_id = $1`, [userId]);
      await tx.query(`UPDATE scm.threepl_links SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [userId]);
    }
    await recordEvent(tx, {
      kind: status === "disabled" ? "person_disabled" : "person_enabled", companyId: head.companyId, threeplId: head.id,
      userId, staffUserId, subject: person.email,
    });
  });
  return { ok: true, person: { ...person, status } };
}
