/* backend/scripts/review-copy/guard.sql on real PostgreSQL, in a database of its own: the review account
   cannot be changed by anything that reaches the copy's database, and sign-in still writes what it writes. */
import { readFileSync } from 'node:fs';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const DB = 'review_guard_test';
const ROLES = ['anon', 'authenticated', 'service_role'];
const guard = () => readFileSync(new URL('../scripts/review-copy/guard.sql', import.meta.url), 'utf8');

let root: Sql;
let sql: Sql;
const made: string[] = [];

const install = (email: string) =>
  sql.begin(async (tx) => {
    await tx`SELECT set_config('review.account_email', ${email}, true)`;
    await tx.unsafe(guard());
  });
const as = (role: string, statement: string, building = false) =>
  sql.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL ROLE ${role}`);
    if (building) await tx.unsafe(`SET LOCAL review.build = 'on'`);
    await tx.unsafe(statement);
    throw new Error('rollback');
  }).then(() => 'allowed', (e: { code?: string; message: string }) => (e.message === 'rollback' ? 'allowed' : e.code ?? e.message));

describePg('the review account guard', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('local TEST_DATABASE_URL only');
    root = postgres(url, { max: 1, onnotice: () => {} });
    for (const role of ROLES) {
      const [found] = await root`SELECT 1 FROM pg_roles WHERE rolname = ${role}`;
      if (found) continue;
      await root.unsafe(`CREATE ROLE ${role} NOLOGIN`);
      made.push(role);
    }
    await root.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await root.unsafe(`CREATE DATABASE ${DB}`);
    parsed.pathname = `/${DB}`;
    sql = postgres(parsed.toString(), { max: 1, onnotice: () => {} });
    await sql.unsafe(`
      CREATE TABLE users (id int PRIMARY KEY, email text, name text, password_hash text, status text, role_id int,
        position_id int, department_id int, totp_enabled int DEFAULT 0, totp_secret text, totp_backup_codes text,
        password_change_required_at timestamptz, last_login_at text);
      CREATE TABLE roles (id int PRIMARY KEY, name text, permissions text);
      CREATE TABLE positions (id int PRIMARY KEY, name text);
      CREATE TABLE departments (id int PRIMARY KEY, name text);
      CREATE TABLE user_companies (user_id int, company_id int);
      CREATE TABLE user_departments (user_id int, department_id int);
      CREATE TABLE user_brands (user_id int, brand text);
      CREATE TABLE field_pins (user_id int, pin_hash text, failed_count int);
      CREATE TABLE role_page_access (role_id int, page_key text, level text);
      CREATE TABLE position_policy (position_id int, cohort text);
      CREATE TABLE position_capabilities (position_id int, capability text);
      INSERT INTO users (id, email, password_hash, status, role_id, position_id, department_id)
        VALUES (7, 'Reviewer@example.test', 'h', 'active', 3, 4, 5), (8, 'other@example.test', 'h', 'active', 9, 10, 11);
      INSERT INTO roles VALUES (3, 'r', '["*"]'), (9, 's', '[]');
      INSERT INTO positions VALUES (4, 'p'), (10, 'q');
      INSERT INTO departments VALUES (5, 'd'), (11, 'e');
      INSERT INTO user_companies VALUES (7, 1), (8, 1);
      INSERT INTO field_pins VALUES (7, 'h', 0);
      GRANT USAGE ON SCHEMA public TO service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    `);
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
    await root?.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    for (const role of made) await root?.unsafe(`DROP ROLE IF EXISTS ${role}`);
    await root?.end();
  }, 60_000);

  test('it will not install without the review account', async () => {
    await expect(install('')).rejects.toThrow('review.account_email');
    await expect(install('nobody@example.test')).rejects.toThrow('not in this database');
  });

  test('installing twice is safe', async () => {
    await install('reviewer@example.test');
    await install('reviewer@example.test');
    expect((await sql`SELECT user_id FROM review_copy_guard`).map((r) => r.user_id)).toEqual([7]);
  });

  test.each([
    `UPDATE users SET password_hash = 'x' WHERE id = 7`,
    `UPDATE users SET email = 'x@example.test' WHERE id = 7`,
    `UPDATE users SET status = 'disabled' WHERE id = 7`,
    `UPDATE users SET role_id = 9 WHERE id = 7`,
    `UPDATE users SET totp_enabled = 1 WHERE id = 7`,
    `UPDATE users SET password_change_required_at = now() WHERE id = 7`,
    `UPDATE users SET id = 70 WHERE id = 7`,
    `DELETE FROM users WHERE id = 7`,
    `DELETE FROM user_companies WHERE user_id = 7`,
    `UPDATE user_companies SET user_id = 8 WHERE user_id = 7`,
    `INSERT INTO user_companies VALUES (7, 2)`,
    `INSERT INTO user_departments VALUES (7, 11)`,
    `INSERT INTO user_brands VALUES (7, 'b')`,
    `DELETE FROM field_pins WHERE user_id = 7`,
    `UPDATE field_pins SET pin_hash = 'x' WHERE user_id = 7`,
    `UPDATE roles SET permissions = '[]' WHERE id = 3`,
    `DELETE FROM roles WHERE id = 3`,
    `INSERT INTO role_page_access VALUES (3, 'sales', 'none')`,
    `UPDATE positions SET name = 'x' WHERE id = 4`,
    `INSERT INTO position_policy VALUES (4, 'x')`,
    `INSERT INTO position_capabilities VALUES (4, 'x')`,
    `DELETE FROM departments WHERE id = 5`,
  ])('refused: %s', async (statement) => {
    expect(await as('service_role', statement)).toBe('42501');
  });

  test.each([
    `UPDATE users SET last_login_at = 'now', totp_backup_codes = '[]', name = 'n' WHERE id = 7`,
    `UPDATE field_pins SET failed_count = 1 WHERE user_id = 7`,
    `UPDATE users SET password_hash = 'x', status = 'disabled' WHERE id = 8`,
    `DELETE FROM user_companies WHERE user_id = 8`,
    `UPDATE roles SET permissions = '[]' WHERE id = 9`,
    `INSERT INTO role_page_access VALUES (9, 'sales', 'none')`,
    `UPDATE positions SET name = 'x' WHERE id = 10`,
    `DELETE FROM departments WHERE id = 11`,
  ])('left open: %s', async (statement) => {
    expect(await as('service_role', statement)).toBe('allowed');
  });

  test('a build that says so may change the account, and the API role cannot drop the guard list', async () => {
    expect(await as('service_role', `UPDATE users SET password_hash = 'x' WHERE id = 7`, true)).toBe('allowed');
    expect(await as('service_role', 'DELETE FROM review_copy_guard')).toBe('42501');
  });
});
