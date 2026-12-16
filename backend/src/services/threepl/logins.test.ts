import { describe, expect, it } from "vitest";
import type { Db, Row } from "./db";
import { invitePerson, setPersonStatus, threeplHead, type ThreeplCompanyHead } from "./logins";

function fakeDb(answer: (text: string, params: unknown[]) => Row[]): Db & { sent: string[] } {
  const sent: string[] = [];
  const db = {
    sent,
    async query<T extends Row = Row>(text: string, params: unknown[] = []): Promise<T[]> { sent.push(text); return answer(text, params) as T[]; },
    async tx<T>(fn: (tx: Db) => Promise<T>): Promise<T> { return fn(db); },
  };
  return db;
}

const head: ThreeplCompanyHead = { id: "11111111-1111-4111-8111-111111111111", name: "NE", companyId: 1, active: true };

describe("3PL logins on the 3PL company form", () => {
  it("finds the company only inside the caller's companies", async () => {
    expect(await threeplHead(fakeDb(() => []), "not-a-uuid", null)).toBeNull();
    expect(await threeplHead(fakeDb(() => [{ id: head.id }]), head.id, [])).toBeNull();
    const db = fakeDb(() => [{ id: head.id, name: "NE", company_id: 2, is_active: true }]);
    expect(await threeplHead(db, head.id, [2])).toEqual({ id: head.id, name: "NE", companyId: 2, active: true });
  });

  it("checks the name, the email and that the company is active", async () => {
    const db = fakeDb(() => []);
    expect(await invitePerson(db, head, { name: "", email: "a@b.com" }, null)).toMatchObject({ ok: false, status: 400 });
    expect(await invitePerson(db, head, { name: "Lim", email: "nope" }, null)).toMatchObject({ ok: false, status: 400 });
    expect(await invitePerson(db, { ...head, active: false }, { name: "Lim", email: "a@b.com" }, null)).toMatchObject({ ok: false, status: 409 });
  });

  it("refuses an email that already signs in for another 3PL", async () => {
    const db = fakeDb((t) => (t.includes("WHERE email = $1") ? [{ t: "22222222-2222-4222-8222-222222222222" }] : []));
    const out = await invitePerson(db, head, { name: "Lim", email: "A@B.com" }, null);
    expect(out).toMatchObject({ ok: false, status: 409, error: "This email already signs in for another 3PL company." });
  });

  it("adds the person and makes a link", async () => {
    const db = fakeDb((t) => {
      if (t.includes("INSERT INTO scm.threepl_users")) return [{ id: 5 }];
      if (t.includes("FROM scm.threepl_users WHERE id = $1 FOR UPDATE")) return [{ id: 5, email: "a@b.com", company_id: 1, threepl_id: head.id, has_password: false, status: "active" }];
      if (t.includes("INSERT INTO scm.threepl_links")) return [{ expires_at: "2026-12-19T10:00:00Z" }];
      return [];
    });
    const out = await invitePerson(db, head, { name: "Lim", email: "A@B.com" }, "staff-1");
    expect(out).toMatchObject({ ok: true, person: { id: 5, email: "a@b.com", hasPassword: false }, link: { expiresAt: "2026-12-19T10:00:00Z" } });
  });

  it("signs a disabled person out at once", async () => {
    const db = fakeDb((t) => (t.includes("FROM scm.threepl_users WHERE threepl_company_id") ? [{ id: 5, name: "Lim", email: "a@b.com", status: "active", has_password: true }] : []));
    const out = await setPersonStatus(db, head, 5, "disabled", "staff-1");
    expect(out).toMatchObject({ ok: true, person: { status: "disabled" } });
    expect(db.sent.some((t) => t.includes("DELETE FROM scm.threepl_sessions"))).toBe(true);
    expect(await setPersonStatus(db, head, 5, "gone", null)).toMatchObject({ ok: false, status: 400 });
  });
});
