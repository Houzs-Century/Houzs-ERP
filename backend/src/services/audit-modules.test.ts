import { describe, expect, it } from "vitest";
import { ENTITY_TYPES } from "../scm/lib/entity-audit";
import { ENTITY_MODULES, entityModuleOf, eventModuleOf, HIDDEN_VALUE, mayReadAudit, NEVER_SHOWN_KEY, neverShownField, scrubShown, stripNeverShown, type AuditViewer } from "./audit-modules";

const NEVER = [
  "pin",
  "PIN",
  "cashier_pin",
  "pinCode",
  "pin_code",
  "passcode",
  "acc_no",
  "accNo",
  "pin_hash",
  "password",
  "password_hash",
  "secret",
  "api_key",
  "apiKey",
  "token",
  "totp_secret",
  "otp_code",
  "ic",
  "ic_no",
  "icNo",
  "icNumber",
  "ic_number",
  "nric",
  "mykad",
  "passport",
  "passport_no",
  "bank",
  "bankDetails",
  "bank_details",
  "bankName",
  "bank_name",
  "bankCode",
  "bank_code",
  "bankBranch",
  "bank_branch",
  "bankAccount",
  "bank_account",
  "bank_account_no",
  "accountNo",
  "account_no",
  "accountNumber",
  "account_number",
  "iban",
  "swift_code",
];
const SHOWN = ["remark", "qty", "unit_price", "customer_name", "phone", "delivery_date", "status", "pickup_point", "shipping_fee", "account_manager", "topic"];

describe("never-shown fields (baseline Hookka #1788)", () => {
  it.each(NEVER)("%s is never shown", (k) => {
    expect(NEVER_SHOWN_KEY.test(k)).toBe(true);
  });
  it.each(SHOWN)("%s is an ordinary field", (k) => {
    expect(NEVER_SHOWN_KEY.test(k)).toBe(false);
  });

  it("as a person reads the field name too", () => {
    for (const f of ["Bank Account No", "IC No", "Bank Name", "Account Number", "PIN"]) expect(neverShownField(f), f).toBe(true);
    expect(neverShownField("Delivery Date")).toBe(false);
  });

  it("removed at any depth, nested bank objects included", () => {
    const r = stripNeverShown({ name: "ZZTEST", bank: { name: "ZZ Bank", account: "1" }, staff: [{ ic_number: "9", pin: "1234", role: "cashier" }] });
    expect(r.value).toEqual({ name: "ZZTEST", staff: [{ role: "cashier" }] });
    expect([...r.removed].sort()).toEqual(["bank", "ic_number", "pin"]);
  });

  it("scrubs a shown value: JSON keeps the rest, unparseable text naming one is hidden whole, plain text untouched", () => {
    expect(scrubShown(JSON.stringify({ remark: "ok", bankDetails: { accountNo: "1" } }))).toBe('{"remark":"ok"}');
    expect(scrubShown('{"pin": "1234", broken')).toBe(HIDDEN_VALUE);
    expect(scrubShown("ZZTEST remark")).toBe("ZZTEST remark");
    expect(scrubShown("[1,2]")).toBe("[1,2]");
  });
});

describe("audit resource -> module read", () => {
  const viewer = (o: Partial<AuditViewer> = {}): AuditViewer => ({ superAdmin: false, has: () => false, hrRead: false, pay: false, scmReadable: () => false, ...o });

  it("security and unknown resources are Super Admin only, whatever else a role holds", () => {
    for (const t of ["user", "role", "position", "company", "ai_connector", "agent", "app_setting", "app_config", "sync_config", "zztest_unknown", null, ""]) {
      const m = eventModuleOf(t);
      expect(m.gate.kind, String(t)).toBe("super");
      expect(mayReadAudit(m, viewer({ has: () => true, hrRead: true, pay: true, scmReadable: () => true }))).toBe(false);
      expect(mayReadAudit(m, viewer({ superAdmin: true }))).toBe(true);
    }
    expect(entityModuleOf("ZZTEST_NEW").gate.kind).toBe("super");
  });

  it("HR needs the HR read; payroll needs pay sight; SCM documents need their area; commission needs area and pay", () => {
    expect(mayReadAudit(eventModuleOf("hr_employee"), viewer({ hrRead: true }))).toBe(true);
    expect(mayReadAudit(eventModuleOf("hr_employee"), viewer())).toBe(false);
    expect(mayReadAudit(eventModuleOf("hr_penalty"), viewer({ hrRead: true }))).toBe(false);
    expect(mayReadAudit(eventModuleOf("hr_penalty"), viewer({ hrRead: true, pay: true }))).toBe(true);
    const po = entityModuleOf("purchase_order");
    expect(po).toEqual({ module: "purchasing", gate: { kind: "scm", area: "scm.procurement.po" } });
    expect(mayReadAudit(po, viewer({ scmReadable: (a) => a === "scm.procurement.po" }))).toBe(true);
    expect(mayReadAudit(entityModuleOf("PAYMENT_VOUCHER"), viewer({ scmReadable: (a) => a === "scm.procurement.po" }))).toBe(false);
    expect(mayReadAudit(entityModuleOf("COMMISSION_MONTH"), viewer({ scmReadable: () => true }))).toBe(false);
    expect(mayReadAudit(entityModuleOf("COMMISSION_MONTH"), viewer({ scmReadable: () => true, pay: true }))).toBe(true);
    expect(mayReadAudit(eventModuleOf("announcement"), viewer({ has: (p) => p === "announcements.read" }))).toBe(true);
  });
});

describe("every SCM audit entity type has a module (one home: scm/lib/entity-audit.ts)", () => {
  it.each([...ENTITY_TYPES])("%s", (t) => {
    expect(ENTITY_MODULES.has(t)).toBe(true);
    expect(entityModuleOf(t).gate.kind).toBe("scm");
  });
  it("and nothing else", () => {
    expect([...ENTITY_MODULES.keys()].filter((k) => !(ENTITY_TYPES as readonly string[]).includes(k))).toEqual([]);
  });
});
