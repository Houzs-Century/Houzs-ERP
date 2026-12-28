import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getActiveShareToken, issueShareToken, resolveShareToken } from "../src/services/contractorShare";
import { getActiveBrandShareToken, issueBrandShareToken, resolveBrandShareToken } from "../src/services/brandShare";
import { getActiveRegionShareToken, issueRegionShareToken, resolveRegionShareToken } from "../src/services/regionShare";
import { shareLinkInDate } from "../src/services/shareLinkLife";
import type { Env } from "../src/types";

const NOW = Date.parse("2027-01-10T00:00:00Z");

function linkMade(createdAt: string | null) {
  const inserted: unknown[][] = [];
  const row = { token: "old", contractor: "ACME", brand: "ACME", region: "sabah-sarawak", revoked_at: null, created_at: createdAt };
  const env = {
    DB: {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          first: async () => Object.fromEntries(
            Object.entries(row).filter(([key]) => sql.slice(0, sql.indexOf("FROM")).includes(key)),
          ),
          run: async () => { if (sql.startsWith("INSERT")) inserted.push(args); },
        }),
      }),
    },
  } as unknown as Env;
  return { env, inserted };
}

const KINDS = [
  ["contractor", (e: Env) => getActiveShareToken(e, "ACME"), (e: Env) => issueShareToken(e, "ACME", 1), (e: Env) => resolveShareToken(e, "old")],
  ["brand", (e: Env) => getActiveBrandShareToken(e, "ACME"), (e: Env) => issueBrandShareToken(e, "ACME", 1), (e: Env) => resolveBrandShareToken(e, "old")],
  ["region", (e: Env) => getActiveRegionShareToken(e, "sabah-sarawak"), (e: Env) => issueRegionShareToken(e, "sabah-sarawak", 1), (e: Env) => resolveRegionShareToken(e, "old")],
] as const;

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe.each(KINDS)("a %s calendar link", (_kind, active, issue, resolve) => {
  test("opens within its year and is the one Copy link hands out", async () => {
    const { env, inserted } = linkMade("2026-02-01T00:00:00Z");
    expect(await resolve(env)).toBeTruthy();
    expect(await active(env)).toBe("old");
    expect(await issue(env)).toBe("old");
    expect(inserted).toHaveLength(0);
  });

  test("stops after a year, and Copy link makes a new one", async () => {
    const { env, inserted } = linkMade("2026-01-01T00:00:00Z");
    expect(await resolve(env)).toBeNull();
    expect(await active(env)).toBeNull();
    expect(await issue(env)).not.toBe("old");
    expect(inserted).toHaveLength(1);
  });
});

test("reads each way a date is stored, and a link without one is not open", () => {
  const eleven = Date.parse("2027-08-01T00:00:00Z");
  for (const at of ["2026-09-04T10:21:13Z", "2026-09-04 10:21:13", "2026-09-04 10:21:13.5+00", "2026-09-04T10:21:13+08:00"]) {
    expect(shareLinkInDate(at, eleven)).toBe(true);
    expect(shareLinkInDate(at, Date.parse("2027-09-06T00:00:00Z"))).toBe(false);
  }
  expect(shareLinkInDate(null, eleven)).toBe(false);
  expect(shareLinkInDate("soon", eleven)).toBe(false);
});
