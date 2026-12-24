import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAttemptSql, type AttemptStore } from "../../tests/lib/fakeAuthAttempts";

vi.mock("../services/failedLogins", () => ({ recordFailedLogin: vi.fn(), recordRateLimitedOnce: vi.fn() }));

const { default: pos } = await import("./pos");
const { hashPassword } = await import("../services/auth");
const { AUTH_ATTEMPT_LIMITS } = await import("../services/authAttempts");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PIN = "482915";
const PIN_HASH = await hashPassword(PIN);
const SHARED_ADDRESS = "2a06:98c0:3600::103";

function shop(o: { counterDown?: boolean } = {}) {
  const counts = new Map() as AttemptStore;
  const sessions: unknown[] = [];
  const asked: string[] = [];
  const DB = {
    prepare(sql: string) {
      let a: unknown[] = [];
      const st = {
        bind: (...x: unknown[]) => ((a = x), st),
        async first() {
          if (o.counterDown && sql.includes("auth_attempts")) throw new Error("down");
          const counted = runAttemptSql(counts, sql, a);
          if (counted !== undefined) return counted;
          asked.push(sql);
          if (sql.includes("FROM scm.pos_pins p")) return a[0] === id(1) ? { pin_hash: PIN_HASH, user_id: 7, position_slug: "sales-exec" } : null;
          return null;
        },
        async all() {
          asked.push(sql);
          return { results: [{ id: id(1), staff_code: "ZZ1", name: "ZZ One" }, { id: id(2), staff_code: "ZZ2", name: "ZZ Two" }] };
        },
        async run() {
          if (runAttemptSql(counts, sql, a) === undefined && sql.startsWith("INSERT INTO sessions")) sessions.push(a);
          return { meta: {} };
        },
      };
      return st;
    },
  };
  const env = { DB } as never;
  const login = (staff: number, pin: string, address = "198.51.100.7") =>
    pos.request("/pin-login", { method: "POST", headers: { "content-type": "application/json", "CF-Connecting-IP": address }, body: JSON.stringify({ staffId: id(staff), pin }) }, env);
  return { env, login, counts, sessions, asked };
}

describe("shop tablet PIN sign-in", () => {
  beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-12-25T00:00:00Z"), toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it("the right PIN signs in and leaves no wrong guesses behind", async () => {
    const s = shop();
    for (let i = 0; i < 3; i++) expect((await s.login(1, PIN)).status).toBe(200);
    expect(s.sessions).toHaveLength(3);
    expect([...s.counts.values()].every((r) => r.count === 0)).toBe(true);
  });

  it("a burst at one member stops at the cap, and the right PIN is refused until the window ends", async () => {
    const s = shop();
    const all = await Promise.all(Array.from({ length: 25 }, () => s.login(1, "111222")));
    expect(all.filter((r) => r.status === 401)).toHaveLength(AUTH_ATTEMPT_LIMITS.posPinStaff.max);
    expect((await s.login(1, PIN)).status).toBe(429);
    vi.setSystemTime(Date.now() + AUTH_ATTEMPT_LIMITS.posPinStaff.windowSec * 1000);
    expect((await s.login(1, PIN)).status).toBe(200);
  });

  it("one address trying one PIN on many members stops at the address cap; another address still signs in", async () => {
    const s = shop();
    const max = AUTH_ATTEMPT_LIMITS.posPinAddressDay.max;
    for (let i = 0; i < max; i++) expect((await s.login(100 + i, "111222")).status).toBe(401);
    expect((await s.login(999, "111222")).status).toBe(429);
    expect((await s.login(1, PIN, "203.0.113.5")).status).toBe(200);
  });

  it("many addresses at one member stop at the day cap", async () => {
    const s = shop();
    let tried = 0;
    for (let i = 0; i < 150; i++) {
      if ((await s.login(1, "111222", `203.0.113.${i}`)).status === 401) tried++;
      else vi.setSystemTime(Date.now() + AUTH_ATTEMPT_LIMITS.posPinStaff.windowSec * 1000);
    }
    expect(tried).toBe(AUTH_ATTEMPT_LIMITS.posPinStaffDay.max);
  });

  it("one address alone cannot use up a member's day", () => {
    expect(AUTH_ATTEMPT_LIMITS.posPinAddressDay.max).toBeLessThan(AUTH_ATTEMPT_LIMITS.posPinStaffDay.max);
  });

  it("the address every proxied visitor shares is not counted as one person", async () => {
    const s = shop();
    await s.login(1, "111222", SHARED_ADDRESS);
    expect([...s.counts.keys()].some((k) => k.includes(SHARED_ADDRESS))).toBe(false);
  });

  it("no counter, no sign-in", async () => {
    const s = shop({ counterDown: true });
    expect((await s.login(1, PIN)).status).toBe(503);
    expect(s.sessions).toHaveLength(0);
  });

  it("only an active member with an active sales profile is looked up", async () => {
    const s = shop();
    await s.login(1, PIN);
    expect(s.asked.join("\n")).toMatch(/s\.active = true[\s\S]*u\.status = 'active'/);
  });

  it("the picker gives every name the same PIN answer and never reads the PIN table", async () => {
    const s = shop();
    const r = (await (await pos.request("/sales-staff", { headers: { "x-company-id": "2" } }, s.env)).json()) as { staff: { has_pin: boolean }[] };
    expect(r.staff.map((x) => x.has_pin)).toEqual([true, true]);
    expect(s.asked.join("\n")).not.toContain("pos_pins");
  });
});
