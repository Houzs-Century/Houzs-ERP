import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../types";
import { LEAVE_OPTIONS, parseLeaveRequest } from "./hr-leave";
import { HRIS_LEAVE_TYPES_URL, SETTINGS_FRESH_MS, SETTINGS_RETRY_MS, loadLeaveOptions, resetLeaveSettingsCache } from "./hr-leave-settings";

const env = { HRIS_SETTINGS_KEY: "k".repeat(32) } as unknown as Env;
const noKeyEnv = {} as unknown as Env;

const type = (code: string, name: string, group: string, order: number, over: Record<string, unknown> = {}) => ({
  code,
  name,
  paid: true,
  half_day_allowed: false,
  attachment_required: false,
  group,
  order,
  ...over,
});
const reply = (over: Record<string, unknown> = {}) => ({
  version: 1,
  groups: [
    { key: "annual", label: "Time off" },
    { key: "medical", label: "Medical" },
    { key: "other", label: "Other" },
  ],
  leave_types: [
    type("emergency", "Emergency Leave", "annual", 20, { half_day_allowed: true }),
    type("annual", "Annual Leave", "annual", 10, { half_day_allowed: true }),
    type("medical", "Medical Leave", "medical", 10, { attachment_required: true }),
    type("birthday", "Birthday Leave", "other", 10, { attachment_required: true }),
  ],
  claim_choices: [{ code: "medical", name: "Medical Claim Only", group: "medical", receipt_required: true }],
  ...over,
});
const ok = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
const status = (code: number) => vi.fn(async () => new Response("{}", { status: code }));

beforeEach(() => resetLeaveSettingsCache());

describe("loadLeaveOptions: HRIS answers", () => {
  it("builds the picker from HRIS: its group order, sort order, half days and attachment rule", async () => {
    const r = await loadLeaveOptions(env, 0, ok(reply()) as unknown as typeof fetch);
    expect(r.source).toBe("hris");
    expect(r.options.map((o) => `${o.group}|${o.label}`)).toEqual([
      "Time off|Annual Leave",
      "Time off|Annual Leave - AM",
      "Time off|Annual Leave - PM",
      "Time off|Emergency Leave",
      "Time off|Emergency Leave - AM",
      "Time off|Emergency Leave - PM",
      "Medical|Medical Leave",
      "Medical|Medical Claim Only",
      "Other|Birthday Leave",
    ]);
    expect(r.options.filter((o) => o.needsAttachment).map((o) => o.value)).toEqual(["MEDICAL_LEAVE", "MEDICAL_CLAIM", "BIRTHDAY_LEAVE"]);
    expect(r.notices).toEqual([]);
  });

  it("follows a setting changed in HRIS after the cache expires", async () => {
    await loadLeaveOptions(env, 0, ok(reply()) as unknown as typeof fetch);
    const changed = reply({ leave_types: [type("annual", "Annual Leave", "annual", 10, { attachment_required: true })] });
    const r = await loadLeaveOptions(env, SETTINGS_FRESH_MS, ok(changed) as unknown as typeof fetch);
    expect(r.options.find((o) => o.value === "ANNUAL_LEAVE")?.needsAttachment).toBe(true);
    expect(r.options.some((o) => o.value === "ANNUAL_LEAVE:AM")).toBe(false);
  });

  it("reads HRIS once within the fresh window", async () => {
    const f = ok(reply());
    await loadLeaveOptions(env, 0, f as unknown as typeof fetch);
    await loadLeaveOptions(env, SETTINGS_FRESH_MS - 1, f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("sends the key as a bearer token and never puts it in the result", async () => {
    const f = ok(reply());
    const r = await loadLeaveOptions(env, 0, f as unknown as typeof fetch);
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toEqual({ authorization: `Bearer ${"k".repeat(32)}` });
    expect(JSON.stringify(r)).not.toContain("k".repeat(32));
  });

  it("lets an applicant file a type HRIS offers and refuses one it dropped", async () => {
    const r = await loadLeaveOptions(env, 0, ok(reply({ leave_types: [type("annual", "Annual Leave", "annual", 10)] })) as unknown as typeof fetch);
    expect(parseLeaveRequest(r.options, "ANNUAL_LEAVE", "2026-12-01", "2026-12-01", null).ok).toBe(true);
    expect(parseLeaveRequest(r.options, "ANNUAL_LEAVE:AM", "2026-12-01", "2026-12-01", null).ok).toBe(false);
    expect(parseLeaveRequest(r.options, "MEDICAL_LEAVE", "2026-12-01", "2026-12-01", null).ok).toBe(false);
  });
});

describe("loadLeaveOptions: HRIS cannot be read", () => {
  it.each([
    ["401", status(401), "unauthorized"],
    ["503", status(503), "not-configured"],
    ["500", status(500), "error"],
    ["a reply that is not the contract", ok({ version: 2, leave_types: [] }), "bad-reply"],
    ["a network failure", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))), "error"],
    ["a timeout", vi.fn(async () => Promise.reject(Object.assign(new Error("t"), { name: "TimeoutError" }))), "timeout"],
  ])("falls back to the built-in list on %s", async (_n, f, failure) => {
    const r = await loadLeaveOptions(env, 0, f as unknown as typeof fetch);
    expect(r.source).toBe("builtin");
    expect(r.failure).toBe(failure);
    expect(r.options).toEqual(LEAVE_OPTIONS);
  });

  it("uses the built-in list without calling HRIS when no key is set", async () => {
    const f = ok(reply());
    const r = await loadLeaveOptions(noKeyEnv, 0, f as unknown as typeof fetch);
    expect(f).not.toHaveBeenCalled();
    expect([r.source, r.failure]).toEqual(["builtin", "no-key"]);
  });

  it("does not ask a failing HRIS again within a minute, then retries", async () => {
    const f = status(503);
    await loadLeaveOptions(env, 0, f as unknown as typeof fetch);
    await loadLeaveOptions(env, SETTINGS_RETRY_MS - 1, f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(1);
    const back = await loadLeaveOptions(env, SETTINGS_RETRY_MS, ok(reply()) as unknown as typeof fetch);
    expect(back.source).toBe("hris");
  });

  it("keeps the last good HRIS list, marked stale, when a later read fails", async () => {
    await loadLeaveOptions(env, 0, ok(reply()) as unknown as typeof fetch);
    const r = await loadLeaveOptions(env, SETTINGS_FRESH_MS, status(503) as unknown as typeof fetch);
    expect([r.source, r.failure]).toEqual(["hris-stale", "not-configured"]);
    expect(r.options.some((o) => o.group === "Time off")).toBe(true);
  });

  it("the built-in list keeps today's picker", () => {
    expect(LEAVE_OPTIONS).toHaveLength(19);
  });
});

describe("a type HRIS has that ERP cannot store", () => {
  it("is left out of the picker and reported to HR, not guessed into another type", async () => {
    const body = reply({
      leave_types: [type("annual", "Annual Leave", "annual", 10), type("study", "Study Leave", "annual", 20)],
      claim_choices: [{ code: "optical", name: "Optical Claim Only", group: "medical", receipt_required: true }],
    });
    const r = await loadLeaveOptions(env, 0, ok(body) as unknown as typeof fetch);
    expect(r.options.map((o) => o.label)).toEqual(["Annual Leave"]);
    expect(r.notices).toHaveLength(2);
    expect(r.notices[0]).toContain("Study Leave");
    expect(r.notices[1]).toContain("Optical Claim Only");
  });

  it("warns when HRIS paid flag differs from the payroll rule", async () => {
    const r = await loadLeaveOptions(env, 0, ok(reply({ leave_types: [type("unpaid", "Unpaid Leave", "annual", 10, { paid: true })] })) as unknown as typeof fetch);
    expect(r.notices).toEqual(['"Unpaid Leave" is paid in HRMS, but ERP payroll still treats it as unpaid.']);
  });
});

describe("default address", () => {
  it("is the HRMS API, so the picker still reads it once HRIS_SETTINGS_URL is unset (Houzs-HRMS #153)", () => {
    expect(HRIS_LEAVE_TYPES_URL).toBe("https://api.hrms.houzscentury.com/integrations/erp/leave-types");
  });
});
