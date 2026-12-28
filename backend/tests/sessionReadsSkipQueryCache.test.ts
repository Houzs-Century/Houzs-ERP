import { env } from "cloudflare:test";
import { beforeEach, describe, expect, test } from "vitest";
import { deleteSession, getUserBySession } from "../src/services/auth";
import { bustMembersOf, bustUserSessions } from "../src/services/sessionCache";
import { FRESH_READ_ANY_DB } from "../src/scm/lib/pgrest-sql";
import type { Env } from "../src/types";

const DB = env.DB;
const NOT_CACHEABLE = /\b(now\(\)|current_timestamp)/i;

/** The database as production sees it: a SELECT that names no volatile or stable function is answered again from the first answer, whatever was saved since. */
function behindQueryCache() {
  const answers = new Map<string, Promise<unknown>>();
  const statements: string[] = [];
  const statement = (sql: string, args: unknown[]) => {
    const real = () => (args.length ? DB.prepare(sql).bind(...args) : DB.prepare(sql));
    const read = <T>(how: string, run: () => Promise<T>): Promise<T> => {
      if (!/^\s*(SELECT|WITH)\b/i.test(sql)) return run();
      statements.push(sql);
      if (NOT_CACHEABLE.test(sql)) return run();
      const key = JSON.stringify([how, sql, args]);
      if (!answers.has(key)) answers.set(key, run());
      return answers.get(key) as Promise<T>;
    };
    return {
      bind: (...next: unknown[]) => statement(sql, next),
      first: () => read("first", () => real().first()),
      all: () => read("all", () => real().all()),
      run: () => real().run(),
    };
  };
  const prepare = (sql: string) => statement(sql, []);
  return { statements, env: { ...env, DB: { prepare } } as unknown as Env };
}

async function insert(sql: string, ...args: unknown[]): Promise<number> {
  return Number((await DB.prepare(sql).bind(...args).run()).meta.last_row_id);
}

async function member(roleId: number, positionId: number | null = null) {
  const id = await insert(
    `INSERT INTO users (email, name, password_hash, role_id, position_id, status, joined_at) VALUES (?, 'Member', 'unused', ?, ?, 'active', datetime('now'))`,
    `m-${crypto.randomUUID()}@test.local`, roleId, positionId,
  );
  const token = `t-${crypto.randomUUID()}`;
  await insert(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`, token, id, new Date(Date.now() + 3_600_000).toISOString());
  return { id, token };
}

const role = (permissions: string[]) =>
  insert(`INSERT INTO roles (name, description, permissions, scope_to_pic) VALUES (?, 'test', ?, 0)`, `r-${crypto.randomUUID()}`, JSON.stringify(permissions));

describe("a session read right after a revocation never gets the answer from before it", () => {
  let cached: ReturnType<typeof behindQueryCache>;
  let roleId = 0;

  beforeEach(async () => {
    cached = behindQueryCache();
    roleId = await role(["users.read"]);
  });

  test("the model really caches a plain SELECT", async () => {
    const read = () => cached.env.DB.prepare(`SELECT permissions FROM roles WHERE id = ?`).bind(roleId).first();
    const before = await read();
    await DB.prepare(`UPDATE roles SET permissions = '[]' WHERE id = ?`).bind(roleId).run();
    expect(await read()).toEqual(before);
  });

  test("a disabled member is signed out", async () => {
    const { id, token } = await member(roleId);
    expect((await getUserBySession(cached.env, token))?.id).toBe(id);
    await DB.prepare(`UPDATE users SET status = 'disabled' WHERE id = ?`).bind(id).run();
    await bustUserSessions(cached.env, id);
    expect(await getUserBySession(cached.env, token)).toBeNull();
  });

  test("a signed-out session stays signed out", async () => {
    const { token } = await member(roleId);
    expect(await getUserBySession(cached.env, token)).not.toBeNull();
    await deleteSession(cached.env, token);
    expect(await getUserBySession(cached.env, token)).toBeNull();
  });

  test("a changed Role, page access and Title capability all arrive", async () => {
    const positionId = await insert(`INSERT INTO positions (name, slug) VALUES (?1, ?1)`, `p-${crypto.randomUUID()}`);
    await insert(`INSERT INTO position_capabilities (position_id, capability) VALUES (?, 'cap.before')`, positionId);
    await insert(`INSERT INTO role_page_access (role_id, page_key, level) VALUES (?, 'team', 'full')`, roleId);
    const { id, token } = await member(roleId, positionId);
    const before = await getUserBySession(cached.env, token);
    expect(before?.permissions).toEqual(["users.read"]);
    expect(before?.position_capabilities).toEqual(["cap.before"]);

    await DB.prepare(`UPDATE roles SET permissions = '["roles.read"]' WHERE id = ?`).bind(roleId).run();
    await DB.prepare(`UPDATE role_page_access SET level = 'none' WHERE role_id = ?`).bind(roleId).run();
    await DB.prepare(`DELETE FROM position_capabilities WHERE position_id = ?`).bind(positionId).run();
    await bustUserSessions(cached.env, id);

    const after = await getUserBySession(cached.env, token);
    expect(after?.permissions).toEqual(["roles.read"]);
    expect(after?.position_capabilities).toEqual([]);
    expect(after?.page_access).not.toEqual(before?.page_access);
  });

  test("a member who joined a Role since its last change is included in the next one", async () => {
    await member(roleId);
    expect(await bustMembersOf(cached.env, "role_id", roleId)).toBe(1);
    await member(roleId);
    expect(await bustMembersOf(cached.env, "role_id", roleId)).toBe(2);
  });

  test("every read that builds the signed-in user is marked as not cacheable", async () => {
    const { token } = await member(roleId, await insert(`INSERT INTO positions (name, slug) VALUES (?1, ?1)`, `p-${crypto.randomUUID()}`));
    await getUserBySession(cached.env, token);
    expect(cached.statements).toHaveLength(5);
    expect(cached.statements.filter((sql) => !sql.includes(FRESH_READ_ANY_DB))).toEqual([]);
  });
});
