import { describe, expect, it } from "vitest";
import { bankRefusal, COMPANY_ACCOUNT_KEYS, SETTINGS_ALSO, companyAccountError, FUND_ACCOUNTS_PATH, isBankKey, isSettingsRoute, SETTINGS_ALLOWLIST, settingsRefusal } from "./mcp-write-fences";
import { matchRoute, WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { confirmRouteAction, proposeRouteChange, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import type { AuthUser } from "./auth";
import type { ModuleSwitches, PendingAction } from "./mcp-store";

const route = (method: string, path: string): CatalogRoute => {
  const r = WRITE_CATALOG.find((x) => x.method === method && x.path === path);
  if (!r) throw new Error(`not in the catalog: ${method} ${path}`);
  return r;
};
const open = WRITE_CATALOG.filter((r) => r.tier !== "never");

describe("bank fence (owner 2026-12-17, as Hookka)", () => {
  it("names bank details, not amounts or ledger codes", () => {
    for (const k of ["bankAccount", "bankName", "bank_name", "bankAccountNo", "payToAccountNo", "payToBankName", "bankAccountName", "iban", "swiftCode", "bank_note", "bankRef", "bankCode", "accountNumber", "payee_bank", "payeeBank", "acc_no", "accNo", "beneficiary_account", "beneficiaryAccountName"]) expect(isBankKey(k), k).toBe(true);
    for (const k of ["bankChargeSen", "amountSen", "accountCode", "creditAccountCode", "feeAccountCode", "transitAccountCode", "name"]) expect(isBankKey(k), k).toBe(false);
  });

  it("every open route that takes a bank key refuses it, at any depth; only the company-account code passes", () => {
    let checked = 0;
    for (const r of open) {
      const allow = COMPANY_ACCOUNT_KEYS[`${r.method} ${r.path}`];
      /* The owner opened the customer refund and the invoice footer by name 2026-12-22, and only the bank keys on
         their own card: every other bank key on those routes, and every bank key anywhere else, is still refused. */
      const openedHere = r.opened ? (r.opensKeys ?? []).filter(isBankKey) : [];
      for (const k of (r.body ?? []).filter(isBankKey)) {
        checked += 1;
        const out = bankRefusal(r, { [k]: "ZZTEST-1" });
        if (k === allow || openedHere.includes(k)) expect(out, `${r.method} ${r.path} ${k}`).toBeNull();
        else expect(out, `${r.method} ${r.path} ${k}`).toMatch(/cannot be sent through the AI/);
      }
    }
    expect(checked).toBeGreaterThan(10);
    expect(bankRefusal(route("POST", "/api/scm/receipts"), { lines: [{ payToBankName: "ZZTEST" }] })).toMatch(/lines\[0\]\.payToBankName/);
    const refund = route("POST", "/api/scm/mfg-sales-orders/:docNo/money/refund");
    expect(bankRefusal(refund, { bankName: "Maybank", bankAccountNo: "1122334455", bankAccountName: "LIM AH KAU" }), "the customer's own refund details").toBeNull();
    expect(bankRefusal(refund, { bankName: "Maybank", iban: "MY12 3456" }), "a key the owner did not open").toMatch(/cannot be sent through the AI/);
  });

  it("the company-account code is a ledger code, never a bank account number, and only on its own routes", () => {
    const receipts = route("POST", "/api/scm/receipts");
    expect(bankRefusal(receipts, { bankAccountCode: "310-0001" })).toBeNull();
    expect(bankRefusal(receipts, { bankAccountCode: "5123 4567 8901" })).toMatch(/not a bank account number/);
    expect(bankRefusal(receipts, { bankAccountCode: 3100001 })).toMatch(/not a bank account number/);
    expect(bankRefusal(route("PATCH", "/api/scm/accounting/settlement/setup/:code"), { bankAccountCode: "310-0001" })).toMatch(/cannot be sent/);
    for (const [k, key] of Object.entries(COMPANY_ACCOUNT_KEYS)) {
      const [m, p] = k.split(" ");
      const r = route(m, p);
      expect(r.tier).not.toBe("never");
      expect(r.body ?? []).toContain(key);
    }
  });
});

describe("settings allowlist (owner 2026-12-17, as Hookka's kv allowlist)", () => {
  it("every open settings route is either on the allowlist or refused; every allowlist entry is an open catalog route", () => {
    const settings = open.filter(isSettingsRoute);
    expect(settings.length).toBeGreaterThan(5);
    for (const r of settings) {
      const listed = Object.prototype.hasOwnProperty.call(SETTINGS_ALLOWLIST, `${r.method} ${r.path}`);
      const params = Object.fromEntries((r.path.match(/:[A-Za-z]+/g) ?? []).map((p) => [p.slice(1), "pos_product_remark"]));
      expect(settingsRefusal(r, params) === null, `${r.method} ${r.path}`).toBe(listed);
    }
    for (const k of Object.keys(SETTINGS_ALLOWLIST)) {
      const [m, p] = k.split(" ");
      expect(route(m, p).tier).not.toBe("never");
    }
  });

  it("refuses the attendance anti-fraud switches and the bank file; a keyed setting only for its listed keys", () => {
    expect(settingsRefusal(route("PUT", "/api/hr/punch-settings"), {})).toMatch(/outside the AI allowlist/);
    expect(settingsRefusal(route("POST", "/api/scm/accounting/bank/config"), {})).toMatch(/outside the AI allowlist/);
    const so = route("PATCH", "/api/scm/so-settings/:key");
    expect(settingsRefusal(so, { key: "pos_product_remark" })).toBeNull();
    expect(settingsRefusal(so, { key: "zztest_unknown" })).toMatch(/zztest_unknown/);
    expect(settingsRefusal(so, { key: "mcp_actions_enabled" })).toMatch(/outside the AI allowlist/);
    expect(settingsRefusal(route("PATCH", "/api/scm/so-settings/:key"), matchRoute("PATCH", "/api/scm/so-settings/pos_product_remark")?.params ?? {})).toBeNull();
  });
});

describe("both fences run in the real propose path; nothing is filed", () => {
  const user = { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: ["*"], permissions_set: new Set(["*"]), company: "HOUZS" } as unknown as AuthUser;
  const ALL_ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));
  const deps = (rows: PendingAction[]): RouteWriteDeps => ({
    user,
    read: async () => ({ ok: true, status: 200, value: { id: 101 } }),
    switches: async () => ({ master: true, modules: ALL_ON }),
    createPending: async (payload, summary) => {
      rows.push({ id: "mcpx_1", kind: "route", payload, summary });
      return "mcpx_1";
    },
    finish: async () => undefined,
    write: async () => ({ status: 500, body: null }),
    audit: async () => undefined,
    now: () => 0,
    approvalsUrl: () => "https://zztest.invalid",
  });

  it("a bank account on an employee and a non-listed setting are refused at propose", async () => {
    const rows: PendingAction[] = [];
    const bank = await proposeRouteChange(deps(rows), { method: "POST", path: "/api/hr/employees", body: { bankAccount: "ZZTEST" }, company: "HOUZS", beforePath: null, title: null });
    expect(bank.isError).toBe(true);
    expect(bank.text).toMatch(/bankAccount cannot be sent/);
    const setting = await proposeRouteChange(deps(rows), { method: "PUT", path: "/api/hr/punch-settings", body: { requireSelfie: false }, company: "HOUZS", beforePath: null, title: null });
    expect(setting.isError).toBe(true);
    expect(setting.status).toBe(403);
    expect(rows).toEqual([]);
  });
});

describe("company-account code: checked as the person against the company's money accounts, at propose and at confirm", () => {
  const accounts = { accounts: [
    { account_code: "310-0001", acc_money: true, is_active: true },
    { account_code: "310-0009", acc_money: true, is_active: false },
    { account_code: "500-0000", acc_money: false, is_active: true },
  ] };
  const reads: string[] = [];
  const read = async (path: string) => {
    reads.push(path);
    return { ok: true as const, status: 200, value: accounts };
  };
  const receipts = route("POST", "/api/scm/receipts");

  it("passes an active money account; refuses an inactive one, a non-money one and an unknown one", async () => {
    expect(await companyAccountError(read, receipts, { bankAccountCode: "310-0001" }, "HOUZS")).toBeNull();
    expect(await companyAccountError(read, receipts, { bankAccountCode: "310-0009" }, "HOUZS")).toMatch(/not one of this company/);
    expect(await companyAccountError(read, receipts, { bankAccountCode: "500-0000" }, "HOUZS")).toMatch(/not one of this company/);
    expect(await companyAccountError(read, receipts, { bankAccountCode: "999-ZZTEST" }, "HOUZS")).toMatch(/not one of this company/);
    expect(reads.every((p) => p === FUND_ACCOUNTS_PATH)).toBe(true);
  });

  it("refuses when the person cannot read the chart; skips routes and bodies without the key", async () => {
    const denied = async () => ({ ok: false as const, status: 403, message: "forbidden", note: "" });
    expect(await companyAccountError(denied, receipts, { bankAccountCode: "310-0001" }, "HOUZS")).toMatch(/could not be checked/);
    expect(await companyAccountError(denied, receipts, { payerName: "ZZTEST" }, "HOUZS")).toBeNull();
    expect(await companyAccountError(denied, route("PUT", "/api/assr/settings"), { bankAccountCode: "310-0001" }, "HOUZS")).toBeNull();
  });
});

describe("a wrong company account is refused again at the ERP Approve, before the write", () => {
  it("a stored receipt whose account is no longer an active money account runs nothing", async () => {
    const writes: string[] = [];
    const user = { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: ["*"], permissions_set: new Set(["*"]), company: "HOUZS" } as unknown as AuthUser;
    const ALL_ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));
    const deps: RouteWriteDeps = {
      user,
      read: async () => ({ ok: true, status: 200, value: { accounts: [{ account_code: "310-0001", acc_money: true, is_active: false }] } }),
      switches: async () => ({ master: true, modules: ALL_ON }),
      createPending: async () => "mcpx_1",
      finish: async () => undefined,
      write: async (_id, _m, path) => {
        writes.push(path);
        return { status: 200, body: { ok: true } };
      },
      audit: async () => undefined,
      now: () => 0,
      approvalsUrl: () => "https://zztest.invalid",
    };
    const row: PendingAction = { id: "mcpx_1", kind: "route", summary: "ZZTEST receipt", payload: { method: "POST", path: "/api/scm/receipts", body: { bankAccountCode: "310-0001" }, company: "HOUZS", tier: "high", recipients: [] } };
    const out = await confirmRouteAction(deps, row, "erp-approval", true);
    expect(out.isError).toBe(true);
    expect(out.note).toBe("company account refused");
    expect(writes).toEqual([]);
  });
});

describe("settings without \"settings\" in the path: the account roles and numbering are under the allowlist rule", () => {
  it("default banks, customer deposits and numbering are refused; the bank defaults are not on the allowlist", () => {
    for (const k of SETTINGS_ALSO) {
      const [method, path] = k.split(" ");
      const hit = matchRoute(method!, path!);
      expect(hit, k).not.toBeNull();
      expect(settingsRefusal(hit!.route, hit!.params), k).toMatch(/outside the AI allowlist/);
    }
    expect(Object.keys(SETTINGS_ALLOWLIST).filter((k) => /accounting\/roles\/BANK/.test(k))).toEqual([]);
  });
});
