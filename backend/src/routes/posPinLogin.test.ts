import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAttemptSql, type AttemptStore } from "../../tests/lib/fakeAuthAttempts";

const session = vi.hoisted(() => ({ origin: "pos" as string | undefined }));
vi.mock("../middleware/auth", () => {
  const signedIn = async (c: { set(k: string, v: unknown): void }, next: () => Promise<void>) => { c.set("user", { id: 7, permissions_set: new Set(["*"]) }); c.set("sessionOrigin", session.origin); await next(); };
  return { auth: signedIn, requirePermission: () => signedIn, requireAnyPermission: () => signedIn };
});
vi.mock("../middleware/companyContext", async (original) => ({
  ...(await original<typeof import("../middleware/companyContext")>()),
  companyContext: (c: { set(k: string, v: unknown): void }, next: () => Promise<void>) => {
    c.set("allowedCompanyIds", [1]);
    return next();
  },
}));
vi.mock("../services/failedLogins", () => ({ recordFailedLogin: vi.fn(), recordRateLimitedOnce: vi.fn() }));

const { default: pos } = await import("./pos");
const { hashPassword } = await import("../services/auth");
const { AUTH_ATTEMPT_LIMITS } = await import("../services/authAttempts");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PIN = "482915";
const PIN_HASH = await hashPassword(PIN);
const PASSWORD = "Zz-test-password-1";
const PASSWORD_HASH = await hashPassword(PASSWORD);
const SHARED_ADDRESS = "2a06:98c0:3600::103";

function shop(o: { counterDown?: boolean; failAt?: string } = {}) {
  const counts = new Map() as AttemptStore;
  const sessions: unknown[] = [];
  const asked: string[] = [];
  const logged: unknown[][] = [];
  let pinRemoved = false;
  const DB = {
    prepare(sql: string) {
      let a: unknown[] = [];
      const st = {
        bind: (...x: unknown[]) => ((a = x), st),
        async first() {
          if (o.counterDown && sql.includes("auth_attempts")) throw new Error("down");
          if (o.failAt && String(a[0]).startsWith(o.failAt)) throw new Error("down");
          const counted = runAttemptSql(counts, sql, a);
          if (counted !== undefined) return counted;
          asked.push(sql);
          if (sql.includes("AS staff_id, s.active")) return { staff_id: id(1), staff_active: true, position_slug: "sales-exec", has_pin: true, updated_at: null };
          if (sql.includes("SELECT id FROM scm.staff")) return { id: id(1) };
          if (sql.includes("SELECT password_hash FROM users")) return { password_hash: PASSWORD_HASH };
          if (sql.includes("SELECT pin_hash FROM scm.pos_pins")) return pinRemoved ? null : { pin_hash: PIN_HASH };
          if (sql.includes("FROM scm.pos_pins p")) return a[0] === id(1) ? { pin_hash: PIN_HASH, user_id: 7, position_slug: "sales-exec" } : null;
          return null;
        },
        async all() {
          asked.push(sql);
          if (sql.includes("FROM user_companies")) return { results: [{ company_id: 1 }] };
          return { results: [{ id: id(1), staff_code: "ZZ1", name: "ZZ One" }, { id: id(2), staff_code: "ZZ2", name: "ZZ Two" }] };
        },
        async run() {
          if (sql.includes("INSERT INTO audit_events")) logged.push(a);
          if (sql.includes("DELETE FROM scm.pos_pins")) pinRemoved = true;
          if (runAttemptSql(counts, sql, a) === undefined && sql.startsWith("INSERT INTO sessions")) sessions.push(a);
          return { meta: {} };
        },
      };
      return st;
    },
  };
  const env = { DB };
  const login = (staff: number, pin: string, address = "198.51.100.7") =>
    pos.request("/pin-login", { method: "POST", headers: { "content-type": "application/json", "CF-Connecting-IP": address }, body: JSON.stringify({ staffId: id(staff), pin }) }, env);
  const post = (path: string, pin: string) => pos.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pin }) }, env);
  const send = (path: string, body: unknown) => pos.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);
  return { env, login, post, send, counts, sessions, asked, logged };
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
    expect(s.counts.get(`pos-pin:${id(1)}`)?.count).toBe(AUTH_ATTEMPT_LIMITS.posPinStaff.max);
    vi.setSystemTime(Date.now() + AUTH_ATTEMPT_LIMITS.posPinStaff.windowSec * 1000);
    expect((await s.login(1, PIN)).status).toBe(200);
  });

  it("one address trying one PIN on many members stops at the address cap; another address still signs in", async () => {
    const s = shop();
    const max = AUTH_ATTEMPT_LIMITS.posPinAddress.max;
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

  it("a try the address cap refuses costs the member nothing", async () => {
    const s = shop();
    for (let i = 0; i < AUTH_ATTEMPT_LIMITS.posPinAddress.max; i++) await s.login(100 + i, "111222");
    for (let i = 0; i < 200; i++) expect((await s.login(1, "111222")).status).toBe(429);
    expect((await s.login(1, PIN, "203.0.113.5")).status).toBe(200);
  });

  it("a burst at a locked member leaves colleagues at the same address alone", async () => {
    const s = shop();
    await Promise.all(Array.from({ length: 200 }, () => s.login(1, "111222")));
    expect((await s.login(2, "111222")).status).toBe(401);
    expect(s.counts.get("pos-pin-address:198.51.100.7")?.count).toBe(AUTH_ATTEMPT_LIMITS.posPinStaff.max + 1);
  });

  it("a counter that fails midway charges nothing", async () => {
    const s = shop({ failAt: "pos-pin-address" });
    for (let i = 0; i < 12; i++) expect((await s.login(1, PIN)).status).toBe(503);
    expect([...s.counts.values()].every((r) => r.count === 0)).toBe(true);
  });

  it("one address alone cannot use up a member's day, however long it tries", async () => {
    const s = shop();
    let tried = 0;
    for (let i = 0; i < 23 * 4; i++) {
      for (let n = 0; n < 15; n++) if ((await s.login(1, "111222")).status === 401) tried++;
      vi.setSystemTime(Date.now() + AUTH_ATTEMPT_LIMITS.posPinStaff.windowSec * 1000);
    }
    expect(tried).toBe(AUTH_ATTEMPT_LIMITS.posPinStaffAtAddress.max);
    expect(tried).toBeLessThan(AUTH_ATTEMPT_LIMITS.posPinStaffDay.max);
    expect((await s.login(1, PIN, "203.0.113.5")).status).toBe(200);
  });

  it("mistakes at the shop do not add up over a day once the right PIN is given", async () => {
    const s = shop();
    for (let i = 0; i < 12; i++) {
      for (let n = 0; n < 3; n++) expect((await s.login(1, "111222")).status).toBe(401);
      expect((await s.login(1, PIN)).status).toBe(200);
      vi.setSystemTime(Date.now() + 3600 * 1000);
    }
  });

  it("one IPv6 line is one address", async () => {
    const s = shop();
    for (let i = 0; i < AUTH_ATTEMPT_LIMITS.posPinAddress.max; i++) await s.login(100 + i, "111222", `2001:db8:1:2::${i.toString(16)}`);
    expect((await s.login(1, PIN, "2001:0db8:1:2:9:9:9:9")).status).toBe(429);
    expect((await s.login(1, PIN, "2001:db8:1:3::1")).status).toBe(200);
  });

  it("one locked member does not stop colleagues at the same address", async () => {
    const s = shop();
    for (let i = 0; i < 200; i++) await s.login(2, "111222");
    expect((await s.login(2, "111222")).status).toBe(429);
    expect((await s.login(1, PIN)).status).toBe(200);
  });

  it("the signed-in PIN check stops at the same cap", async () => {
    const s = shop();
    const check = () => s.post("/verify-pin", "111222");
    for (let i = 0; i < AUTH_ATTEMPT_LIMITS.posPinStaff.max; i++) expect((await check()).status).toBe(200);
    expect((await check()).status).toBe(429);
  });

  it.each(["/set-pin", "/admin-set-pin/7"])("%s refuses an easy PIN, and a new PIN frees a locked member", async (path) => {
    const s = shop();
    expect((await s.post(path, "123456")).status).toBe(400);
    expect((await s.post(path, "777777")).status).toBe(400);
    for (let i = 0; i < 12; i++) await s.login(1, "111222");
    expect((await s.login(1, PIN)).status).toBe(429);
    expect((await s.send(path, { pin: PIN, confirm_password: PASSWORD })).status).toBe(200);
    expect((await s.login(1, PIN)).status).toBe(200);
  });

  it("a new PIN frees a member held back at one address", async () => {
    const s = shop();
    for (let i = 0; i < 4; i++) {
      for (let n = 0; n < 10; n++) await s.login(1, "111222");
      vi.setSystemTime(Date.now() + AUTH_ATTEMPT_LIMITS.posPinStaff.windowSec * 1000);
    }
    expect((await s.login(1, PIN)).status).toBe(429);
    expect((await s.send("/set-pin", { pin: PIN, confirm_password: PASSWORD })).status).toBe(200);
    expect((await s.login(1, PIN)).status).toBe(200);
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

describe("changing one's own shop PIN", () => {
  const NEW_PIN = "739251";

  it("takes the current PIN or the account password", async () => {
    const s = shop();
    const none = await s.send("/set-pin", { pin: NEW_PIN });
    expect(none.status).toBe(428);
    expect(await none.json()).toMatchObject({ message: "Enter your current PIN or your account password to change the PIN." });
    expect((await s.send("/set-pin", { pin: NEW_PIN, current_pin: "111222" })).status).toBe(401);
    expect((await s.send("/set-pin", { pin: NEW_PIN, confirm_password: "wrong" })).status).toBe(422);
    expect((await s.send("/set-pin", { pin: NEW_PIN, current_pin: PIN })).status).toBe(200);
    expect((await s.send("/set-pin", { pin: NEW_PIN, confirm_password: PASSWORD })).status).toBe(200);
  });

  it("someone with no PIN yet is asked for their password", async () => {
    const s = shop();
    expect((await s.send("/admin-reset-pin/7", {})).status).toBe(200);
    const asked = await s.send("/set-pin", { pin: NEW_PIN, current_pin: PIN });
    expect(asked.status).toBe(428);
    expect(await asked.json()).toMatchObject({ error: "step_up_required", needs_code: false });
  });

  it("a proof that is sent is always checked, and wrong passwords are capped", async () => {
    const s = shop();
    expect((await s.send("/set-pin", { pin: NEW_PIN, current_pin: "111222" })).status).toBe(401);
    for (let i = 0; i < AUTH_ATTEMPT_LIMITS.posPinStaff.max; i++) await s.send("/set-pin", { pin: NEW_PIN, confirm_password: "wrong" });
    expect((await s.send("/set-pin", { pin: NEW_PIN, confirm_password: PASSWORD })).status).toBe(429);
  });

  it("each change and removal leaves a log row without the PIN", async () => {
    const s = shop();
    expect((await s.send("/set-pin", { pin: NEW_PIN, current_pin: PIN })).status).toBe(200);
    expect((await s.send("/admin-set-pin/7", { pin: NEW_PIN })).status).toBe(200);
    expect((await s.send("/admin-reset-pin/7", {})).status).toBe(200);
    expect(s.logged.map((row) => row[2])).toEqual(["user.pos_pin.self_set", "user.pos_pin.set", "user.pos_pin.clear"]);
    expect(JSON.stringify(s.logged)).not.toContain(NEW_PIN);
  });
});
