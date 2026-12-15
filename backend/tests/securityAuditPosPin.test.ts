// Security audit ERP-01 (2026-12-15) and its review: the POS 6-digit PIN door.
//   - the staff list and the PIN door answer only a paired POS terminal;
//   - every guess reserves a slot in scm.attempt_guard (its own table, not the
//     2990 scm.pos_pin_attempts) before the PIN is checked; a locked key is
//     neither counted again nor allowed to charge the others; a guard error
//     refuses (fail-closed);
//   - a 2FA member gets a challenge, and the POS 2FA step has its own counter;
//   - set-pin / verify-pin are guarded; impersonation cannot set a PIN or open
//     the ERP; an admin can lift a lock;
//   - a PIN session is POS-scoped on the server.
// The routes run against a fake D1-shaped binding that implements the guard
// function's contract; tests-pg/attemptGuard.pg.test.ts proves the real function.
import { describe, expect, test, vi } from "vitest";
import { Hono } from "hono";

vi.mock("../src/routes/pos-device", () => ({
  authenticateDeviceToken: vi.fn(async (_env: unknown, token: string | undefined) =>
    token === "paired-device" ? { id: 3, company_id: 2, code: "T-01" } : "device_token_required"),
}));

vi.mock("../src/middleware/auth", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/middleware/auth")>();
  const passIfUser = async (c: { get(k: string): unknown; json(b: unknown, s: number): Response }, next: () => Promise<void>) => {
    if (!c.get("user")) return c.json({ error: "not_authenticated" }, 401);
    await next();
  };
  return { ...real, auth: passIfUser, requirePermission: () => passIfUser };
});

const gateCalls: string[] = [];
vi.mock("../src/routes/lib/actor-grant-gate", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/routes/lib/actor-grant-gate")>();
  return {
    ...real,
    targetControlRefusal: async (_c: unknown, id: number) => { gateCalls.push(`control:${id}`); return null; },
    stepUpRefusal: async (_c: unknown, body: { confirm_password?: string }) => {
      gateCalls.push("stepUp");
      return body?.confirm_password ? null : { status: 428, body: { error: "step_up_required", code: "step_up_required", needs_code: false } };
    },
  };
});

import pos from "../src/routes/pos";
import authRoutes from "../src/routes/auth";
import { hashPassword } from "../src/services/auth";
import { posSessionRefusal } from "../src/middleware/auth";
import { ATTEMPT_POLICIES, lockSecondsFor, posPinKeys, type AttemptKind } from "../src/services/attemptGuard";

const STAFF = "11111111-2222-4333-8444-555555555555";
type Call = { sql: string; binds: unknown[] };
type Opts = {
  pinHash: string;
  totp?: boolean;
  guardThrows?: boolean;
  user?: Record<string, unknown>;
  locked?: string[];
  userRow?: Record<string, unknown>;
};

function policyFor(cap: unknown): AttemptKind {
  return (Object.entries(ATTEMPT_POLICIES).find(([, p]) => p.cap === Number(cap))?.[0] ?? "staff") as AttemptKind;
}

function fakeEnv(opts: Opts) {
  const counts = new Map<string, number>();
  const locked = new Set(opts.locked ?? []);
  const calls: Call[] = [];
  const kv = new Map<string, string>();
  const stmt = (sql: string, binds: unknown[]) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => {
      calls.push({ sql, binds });
      if (sql.includes("scm.reserve_attempt")) {
        if (opts.guardThrows) throw new Error("database unavailable");
        const k = String(binds[0]);
        if (locked.has(k)) return { allowed: false, retry_after: 600, newly_locked: false };
        const n = (counts.get(k) ?? 0) + 1;
        if (n > Number(binds[1])) {
          counts.set(k, 0);
          locked.add(k);
          return { allowed: false, retry_after: Number(binds[3]), newly_locked: true };
        }
        counts.set(k, n);
        return { allowed: true, retry_after: 0, newly_locked: false };
      }
      if (sql.includes("FROM scm.pos_pins p")) {
        return { pin_hash: opts.pinHash, user_id: 7, position_slug: "sales_executive", status: "active", totp_enabled: opts.totp ? 1 : 0 };
      }
      if (sql.includes("SELECT pin_hash FROM scm.pos_pins")) return { pin_hash: opts.pinHash };
      if (sql.includes("SELECT id FROM scm.staff WHERE user_id")) return { id: STAFF };
      if (sql.includes("SELECT password_hash, totp_enabled")) return opts.userRow ?? null;
      if (sql.includes("FROM users WHERE id") && sql.includes("totp_secret")) return opts.userRow ?? null;
      return null;
    },
    run: async () => {
      calls.push({ sql, binds });
      if (sql.startsWith("DELETE FROM scm.attempt_guard")) { counts.delete(String(binds[0])); locked.delete(String(binds[0])); }
      if (sql.startsWith("UPDATE scm.attempt_guard")) counts.set(String(binds[0]), Math.max((counts.get(String(binds[0])) ?? 0) - 1, 0));
      return { meta: { changes: 1 } };
    },
    all: async () => {
      calls.push({ sql, binds });
      return { results: [{ id: STAFF, staff_code: "S-01", name: "Aina", has_pin: true }] };
    },
  });
  const env = {
    DB: { prepare: (sql: string) => stmt(sql, []) },
    SESSION_CACHE: {
      put: async (k: string, v: string) => { kv.set(k, v); },
      get: async (k: string) => kv.get(k) ?? null,
      delete: async (k: string) => { kv.delete(k); },
    },
  };
  return { env, calls, kv, counts, locked };
}

function app(user?: Record<string, unknown>) {
  const a = new Hono();
  if (user) {
    a.use("*", async (c, next) => {
      c.set("user" as never, user as never);
      await next();
    });
  }
  a.route("/api/pos", pos);
  return a;
}

const login = (env: unknown, pin: string, device: string | null) =>
  app().request(
    "/api/pos/pin-login",
    {
      method: "POST",
      headers: { "content-type": "application/json", ...(device ? { "X-POS-Device": device } : {}) },
      body: JSON.stringify({ staffId: STAFF, pin }),
    },
    env as never,
  );

const guardKeys = (calls: Call[]) => calls.filter((c) => c.sql.includes("scm.reserve_attempt")).map((c) => String(c.binds[0]));

describe("the staff list is not public", () => {
  test("GET /api/pos/sales-staff without a paired terminal is refused and reads nothing", async () => {
    const { env, calls } = fakeEnv({ pinHash: "x$y" });
    const res = await app().request("/api/pos/sales-staff", { headers: { "x-company-id": "1" } }, env as never);
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  test("a paired terminal lists its OWN company's staff; another company header is refused", async () => {
    const { env, calls } = fakeEnv({ pinHash: "x$y" });
    const ok = await app().request("/api/pos/sales-staff", { headers: { "X-POS-Device": "paired-device" } }, env as never);
    expect(ok.status).toBe(200);
    expect(calls[0]!.binds).toEqual([2]);
    const other = await app().request("/api/pos/sales-staff", { headers: { "X-POS-Device": "paired-device", "x-company-id": "1" } }, env as never);
    expect(other.status).toBe(403);
  });
});

describe("POST /api/pos/pin-login", () => {
  test("an unpaired caller is refused before any PIN is checked", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813") });
    expect((await login(env, "246813", null)).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  test("the guard is the attempt_guard function, never the 2990 pos_pin_attempts table", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813") });
    await login(env, "246813", "paired-device");
    expect(calls.some((c) => c.sql.includes("pos_pin_attempts"))).toBe(false);
    expect(guardKeys(calls)).toEqual(["dev:3", "co:2", `staff:${STAFF}`]);
  });

  test("a guard that cannot count refuses the attempt (fail-closed)", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813"), guardThrows: true });
    expect((await login(env, "246813", "paired-device")).status).toBe(503);
    expect(calls.some((c) => c.sql.includes("FROM scm.pos_pins p"))).toBe(false);
    expect(calls.some((c) => c.sql.includes("INSERT INTO sessions"))).toBe(false);
  });

  test("a burst of wrong PINs reaches the PIN check at most the staff cap", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813") });
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => login(env, String(100000 + i), "paired-device")));
    expect(calls.filter((c) => c.sql.includes("FROM scm.pos_pins p")).length).toBeLessThanOrEqual(ATTEMPT_POLICIES.staff.cap);
    expect(results.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(12 - ATTEMPT_POLICIES.staff.cap);
  });

  test("a locked staff key does not charge the device or the company: their slots are refunded", async () => {
    const { env, counts } = fakeEnv({ pinHash: await hashPassword("246813"), locked: [`staff:${STAFF}`] });
    const res = await login(env, "246813", "paired-device");
    expect(res.status).toBe(429);
    expect(counts.get("dev:3")).toBe(0);
    expect(counts.get("co:2")).toBe(0);
  });

  test("a locked device is refused before any member's own key is counted", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813"), locked: ["dev:3"] });
    expect((await login(env, "246813", "paired-device")).status).toBe(429);
    expect(guardKeys(calls)).toEqual(["dev:3"]);
  });

  test("the PIN is looked up inside the terminal's company", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813") });
    await login(env, "246813", "paired-device");
    const lookup = calls.find((c) => c.sql.includes("FROM scm.pos_pins p"))!;
    expect(lookup.sql).toContain("uc.company_id = ?");
    expect(lookup.binds).toEqual([2, STAFF]);
  });

  test("a correct PIN mints a session stamped 'pos' and clears the staff key", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813") });
    const res = await login(env, "246813", "paired-device");
    expect(res.status).toBe(200);
    expect(calls.find((c) => c.sql.includes("INSERT INTO sessions"))!.binds[3]).toBe("pos");
    expect(calls.some((c) => c.sql.startsWith("DELETE FROM scm.attempt_guard") && c.binds[0] === `staff:${STAFF}`)).toBe(true);
  });

  test("a 2FA member gets a challenge on the POS door, never a session", async () => {
    const { env, calls, kv } = fakeEnv({ pinHash: await hashPassword("246813"), totp: true });
    const res = await login(env, "246813", "paired-device");
    const body = (await res.json()) as { token?: string; totp_required?: boolean; challenge?: string };
    expect(body.token).toBeUndefined();
    expect(body.totp_required).toBe(true);
    expect(calls.some((c) => c.sql.includes("INSERT INTO sessions"))).toBe(false);
    expect(kv.get(`2fa:${body.challenge}`)).toBe("7:0:pos");
  });
});

describe("company-wide guesses are throttled briefly and reported", () => {
  test("the company key locks for a minute at most, never a day", () => {
    const p = ATTEMPT_POLICIES.company;
    expect(lockSecondsFor(p, 0)).toBe(60);
    expect(lockSecondsFor(p, 10)).toBe(60);
    expect(lockSecondsFor(ATTEMPT_POLICIES.staff, 0)).toBe(15 * 60);
    expect(lockSecondsFor(ATTEMPT_POLICIES.staff, 1)).toBe(30 * 60);
    expect(lockSecondsFor(ATTEMPT_POLICIES.staff, 9)).toBe(24 * 60 * 60);
  });

  test("the guess that trips the company cap writes an audit row", async () => {
    const { env, calls, counts } = fakeEnv({ pinHash: await hashPassword("246813") });
    counts.set("co:2", ATTEMPT_POLICIES.company.cap);
    const res = await login(env, "111111", "paired-device");
    expect(res.status).toBe(429);
    const audit = calls.find((c) => c.sql.includes("INSERT INTO audit_log") || c.sql.includes("audit"));
    expect(audit?.binds.some((b) => b === "auth.pos_pin.company_throttled")).toBe(true);
  });

  test("keys name the staff member, the device and the company (no forgeable client address)", () => {
    expect(posPinKeys({ staffId: STAFF, terminalId: 3, companyId: 2 }).map((k) => k.key)).toEqual(["dev:3", "co:2", `staff:${STAFF}`]);
  });
});

const member = { id: 7, permissions: [], permissions_set: new Set<string>(), role_name: "Sales", position_name: "Sales Executive", page_access: {} };
const post = (user: unknown, path: string, body: unknown, env: unknown) =>
  app(user as Record<string, unknown>).request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env as never);

describe("a member's own PIN", () => {
  test("set-pin without the current PIN or the account password is refused", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813"), userRow: { password_hash: "x$y", totp_enabled: 0 } });
    const res = await post(member, "/api/pos/set-pin", { pin: "135790" }, env);
    expect(res.status).toBe(428);
    expect(calls.some((c) => c.sql.includes("INSERT INTO scm.pos_pins"))).toBe(false);
  });

  test("set-pin with the right current PIN changes it and is audited", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813") });
    const res = await post(member, "/api/pos/set-pin", { pin: "135790", current_pin: "246813" }, env);
    expect(res.status).toBe(200);
    expect(calls.some((c) => c.sql.includes("INSERT INTO scm.pos_pins"))).toBe(true);
    expect(calls.some((c) => c.binds.includes("user.pos_pin.self_set"))).toBe(true);
  });

  test("a wrong current PIN is counted on the staff key and refused", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813") });
    const res = await post(member, "/api/pos/set-pin", { pin: "135790", current_pin: "000000" }, env);
    expect(res.status).toBe(401);
    expect(guardKeys(calls)).toEqual([`staff:${STAFF}`]);
    expect(calls.some((c) => c.sql.includes("INSERT INTO scm.pos_pins"))).toBe(false);
  });

  test("an impersonation session cannot set a PIN", async () => {
    const { env } = fakeEnv({ pinHash: await hashPassword("246813") });
    const res = await post({ ...member, impersonator: { id: 1 } }, "/api/pos/set-pin", { pin: "135790", current_pin: "246813" }, env);
    expect(res.status).toBe(403);
  });

  test("verify-pin is rate-limited on the staff key", async () => {
    const { env } = fakeEnv({ pinHash: await hashPassword("246813") });
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await post(member, "/api/pos/verify-pin", { pin: "000000" }, env)).status);
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses[5]).toBe(429);
  });
});

describe("POS Admin can lift a lock", () => {
  const admin = { id: 1, permissions: ["users.manage"], permissions_set: new Set(["users.manage"]), role_name: "HR", position_name: null, page_access: {} };
  test("admin-unlock-pin needs the admin's own password, takes the full takeover rule, and clears the PIN, 2FA and step-up keys", async () => {
    const { env, calls } = fakeEnv({ pinHash: "x$y", locked: [`staff:${STAFF}`] });
    gateCalls.length = 0;
    expect((await post(admin, "/api/pos/admin-unlock-pin/7", {}, env)).status).toBe(428);
    expect(calls.some((c) => c.sql.startsWith("DELETE FROM scm.attempt_guard"))).toBe(false);
    const res = await post(admin, "/api/pos/admin-unlock-pin/7", { confirm_password: "x" }, env);
    expect(res.status).toBe(200);
    expect(gateCalls).toContain("control:7");
    const cleared = calls.filter((c) => c.sql.startsWith("DELETE FROM scm.attempt_guard")).map((c) => c.binds[0]);
    expect(cleared).toEqual([`staff:${STAFF}`, "totp:7", "stepup:7"]);
    expect(calls.some((c) => c.binds.includes("user.pos_pin.unlock"))).toBe(true);
  });

  test("admin-unlock-pin refuses an impersonation session", async () => {
    const { env } = fakeEnv({ pinHash: "x$y" });
    expect((await post({ ...admin, impersonator: { id: 9 } }, "/api/pos/admin-unlock-pin/7", { confirm_password: "x" }, env)).status).toBe(403);
  });

  test("admin-reset-pin also clears the staff guard key", async () => {
    const { env, calls } = fakeEnv({ pinHash: "x$y", locked: [`staff:${STAFF}`] });
    expect((await post(admin, "/api/pos/admin-reset-pin/7", {}, env)).status).toBe(200);
    expect(calls.some((c) => c.sql.startsWith("DELETE FROM scm.attempt_guard") && c.binds[0] === `staff:${STAFF}`)).toBe(true);
  });

  test("admin-set-pin uses the full takeover rule and refuses an impersonation session", async () => {
    const { env } = fakeEnv({ pinHash: "x$y" });
    expect((await post({ ...admin, impersonator: { id: 9 } }, "/api/pos/admin-set-pin/7", { pin: "135790", confirm_password: "x" }, env)).status).toBe(403);
  });
});

describe("the ERP door refuses borrowed sessions", () => {
  test("exchange-web-session refuses an impersonation session", async () => {
    const { env, calls } = fakeEnv({ pinHash: "x$y" });
    const res = await post({ ...member, impersonator: { id: 1 } }, "/api/pos/exchange-web-session", {}, env);
    expect(res.status).toBe(403);
    expect(calls.some((c) => c.sql.includes("INSERT INTO sessions"))).toBe(false);
  });
});

describe("POS 2FA has its own counter", () => {
  async function totpLogin(env: ReturnType<typeof fakeEnv>["env"], challenge: string) {
    const a = new Hono();
    a.route("/api/auth", authRoutes);
    return a.request("/api/auth/totp/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challenge, code: "000000" }) }, env as never);
  }

  test("wrong codes from fresh PIN logins still lock: a correct PIN does not reset the 2FA count", async () => {
    const f = fakeEnv({ pinHash: "x$y", userRow: { totp_secret: "JBSWY3DPEHPK3PXP", totp_enabled: 1, totp_backup_codes: null, totp_last_step: null, status: "active", password_change_required_at: null } });
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      await f.env.SESSION_CACHE.put(`2fa:c${i}`, "7:0:pos");
      statuses.push((await totpLogin(f.env, `c${i}`)).status);
    }
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses[5]).toBe(429);
    expect(guardKeys(f.calls).every((k) => k === "totp:7")).toBe(true);
  });
});

describe("a POS PIN session reaches only the POS surface", () => {
  const sess = { session_origin: "pos" };
  test.each(["/api/scm/mfg-sales-orders", "/api/pos/sales-stats", "/api/pos/verify-pin", "/api/it-support/tickets"])("%s is open", (path) => {
    expect(posSessionRefusal(sess, path)).toBeNull();
  });
  test.each(["/api/users", "/api/roles/3", "/api/pos/exchange-web-session", "/api/pos/admin-set-pin/9", "/api/pos/admin-unlock-pin/9", "/api/projects/attachments/x", "/api/scmx"])("%s is refused", (path) => {
    expect(posSessionRefusal(sess, path)?.status).toBe(403);
  });
  test("every other session is untouched", () => {
    expect(posSessionRefusal({ session_origin: null }, "/api/users")).toBeNull();
    expect(posSessionRefusal({ session_origin: "field" }, "/api/users")).toBeNull();
  });
});
