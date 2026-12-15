// Security audit ERP-01 (2026-12-15): the POS 6-digit PIN door.
//   - the staff list and the PIN door answer only a paired POS terminal;
//   - every attempt reserves a slot before the PIN is checked, so a parallel
//     burst cannot slip past the cap, and a guard error refuses (fail-closed);
//   - a 2FA member gets a challenge, not a session;
//   - a PIN session is POS-scoped on the server.
// The route runs against a fake D1-shaped binding; tests-pg/posPinGuard.pg.test.ts
// proves the same reserve statement on real Postgres.
import { describe, expect, test, vi } from "vitest";
import { Hono } from "hono";

vi.mock("../src/routes/pos-device", () => ({
  authenticateDeviceToken: vi.fn(async (_env: unknown, token: string | undefined) =>
    token === "paired-device" ? { id: 3, company_id: 2, code: "T-01" } : "device_token_required"),
}));

import pos from "../src/routes/pos";
import { hashPassword } from "../src/services/auth";
import { posSessionRefusal } from "../src/middleware/auth";
import { POS_PIN_CAPS, lockSeconds, posPinKeys, reserveVerdict } from "../src/services/posPinGuard";

const STAFF = "11111111-2222-4333-8444-555555555555";
type Call = { sql: string; binds: unknown[] };

function fakeEnv(opts: { pinHash: string; totp?: boolean; reserveThrows?: boolean }) {
  const counts = new Map<string, number>();
  const calls: Call[] = [];
  const kvPut = vi.fn(async () => undefined);
  const stmt = (sql: string, binds: unknown[]) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => {
      calls.push({ sql, binds });
      if (sql.includes("INSERT INTO scm.pos_pin_attempts")) {
        if (opts.reserveThrows) throw new Error("database unavailable");
        const k = String(binds[0]);
        const n = (counts.get(k) ?? 0) + 1;
        counts.set(k, n);
        return { fail_count: n, start_epoch: 1_000, now_epoch: 1_001 };
      }
      if (sql.includes("FROM scm.pos_pins p")) {
        return { pin_hash: opts.pinHash, user_id: 7, position_slug: "sales_executive", status: "active", totp_enabled: opts.totp ? 1 : 0 };
      }
      return null;
    },
    run: async () => {
      calls.push({ sql, binds });
      return { meta: { changes: 1 } };
    },
    all: async () => {
      calls.push({ sql, binds });
      return { results: [{ id: STAFF, staff_code: "S-01", name: "Aina", has_pin: true }] };
    },
  });
  const env = { DB: { prepare: (sql: string) => stmt(sql, []) }, SESSION_CACHE: { put: kvPut, get: async () => null, delete: async () => undefined } };
  return { env, calls, kvPut };
}

function app() {
  const a = new Hono();
  a.route("/api/pos", pos);
  return a;
}

const login = (env: unknown, pin: string, device: string | null) =>
  app().request(
    "/api/pos/pin-login",
    {
      method: "POST",
      headers: { "content-type": "application/json", ...(device ? { "X-POS-Device": device } : {}), "CF-Connecting-IP": "203.0.113.9" },
      body: JSON.stringify({ staffId: STAFF, pin }),
    },
    env as never,
  );

describe("the staff list is not public", () => {
  test("GET /api/pos/sales-staff without a paired terminal is refused and reads nothing", async () => {
    const { env, calls } = fakeEnv({ pinHash: "x$y" });
    const res = await app().request("/api/pos/sales-staff", { headers: { "x-company-id": "1" } }, env as never);
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  test("a paired terminal lists its OWN company's staff, whatever company header it sends", async () => {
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
    const res = await login(env, "246813", null);
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  test("a guard that cannot count refuses the attempt (fail-closed)", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813"), reserveThrows: true });
    const res = await login(env, "246813", "paired-device");
    expect(res.status).toBe(503);
    expect(calls.some((c) => c.sql.includes("FROM scm.pos_pins p"))).toBe(false);
    expect(calls.some((c) => c.sql.includes("INSERT INTO sessions"))).toBe(false);
  });

  test("a parallel burst of wrong PINs reaches the PIN check at most the staff cap", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813") });
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => login(env, String(100000 + i), "paired-device")));
    const checked = calls.filter((c) => c.sql.includes("FROM scm.pos_pins p")).length;
    expect(checked).toBeLessThanOrEqual(POS_PIN_CAPS.staff);
    expect(results.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(12 - POS_PIN_CAPS.staff);
  });

  test("the PIN is looked up inside the terminal's company", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813") });
    await login(env, "246813", "paired-device");
    const lookup = calls.find((c) => c.sql.includes("FROM scm.pos_pins p"))!;
    expect(lookup.sql).toContain("uc.company_id = ?");
    expect(lookup.binds).toEqual([2, STAFF]);
  });

  test("a correct PIN mints a session stamped 'pos'", async () => {
    const { env, calls } = fakeEnv({ pinHash: await hashPassword("246813") });
    const res = await login(env, "246813", "paired-device");
    expect(res.status).toBe(200);
    const insert = calls.find((c) => c.sql.includes("INSERT INTO sessions"))!;
    expect(insert.binds[3]).toBe("pos");
  });

  test("a 2FA member gets a challenge on the POS door, never a session", async () => {
    const { env, calls, kvPut } = fakeEnv({ pinHash: await hashPassword("246813"), totp: true });
    const res = await login(env, "246813", "paired-device");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token?: string; totp_required?: boolean };
    expect(body.token).toBeUndefined();
    expect(body.totp_required).toBe(true);
    expect(calls.some((c) => c.sql.includes("INSERT INTO sessions"))).toBe(false);
    expect(String((kvPut.mock.calls[0] as unknown[])[1])).toBe("7:0:pos");
  });
});

describe("the guard's arithmetic", () => {
  test("keys cover the staff member, the device, the company and the caller's address", () => {
    expect(posPinKeys({ staffId: STAFF, terminalId: 3, companyId: 2, ip: "203.0.113.9" }).map((k) => k.key)).toEqual([
      `staff:${STAFF}`, "dev:3", "co:2", "ip:203.0.113.9",
    ]);
  });

  test("past the cap the wait doubles with every further attempt, up to a day", () => {
    expect(lockSeconds(5, 5)).toBe(15 * 60);
    expect(lockSeconds(6, 5)).toBe(30 * 60);
    expect(lockSeconds(7, 5)).toBe(60 * 60);
    expect(lockSeconds(40, 5)).toBe(24 * 60 * 60);
  });

  test("one key over its cap refuses the attempt; a missing row refuses too", () => {
    const row = (n: number) => ({ fail_count: n, start_epoch: 0, now_epoch: 60 });
    expect(reserveVerdict([{ kind: "staff", row: row(5) }, { kind: "device", row: row(1) }]).allowed).toBe(true);
    const over = reserveVerdict([{ kind: "staff", row: row(6) }, { kind: "device", row: row(1) }]);
    expect(over).toEqual({ allowed: false, retryAfter: 30 * 60 - 60 });
    expect(reserveVerdict([{ kind: "staff", row: null }]).allowed).toBe(false);
    expect(reserveVerdict([]).allowed).toBe(false);
  });
});

describe("a POS PIN session reaches only the POS surface", () => {
  const pos = { session_origin: "pos" };
  test.each(["/api/scm/mfg-sales-orders", "/api/pos/sales-stats", "/api/pos/verify-pin", "/api/it-support/tickets"])("%s is open", (path) => {
    expect(posSessionRefusal(pos, path)).toBeNull();
  });
  test.each(["/api/users", "/api/roles/3", "/api/pos/exchange-web-session", "/api/pos/admin-set-pin/9", "/api/projects/attachments/x", "/api/scmx"])("%s is refused", (path) => {
    expect(posSessionRefusal(pos, path)?.status).toBe(403);
  });
  test("every other session is untouched", () => {
    expect(posSessionRefusal({ session_origin: null }, "/api/users")).toBeNull();
    expect(posSessionRefusal({ session_origin: "field" }, "/api/users")).toBeNull();
  });
});
