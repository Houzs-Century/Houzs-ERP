import { describe, expect, it } from "vitest";
import { HIDDEN_VALUE, NEVER_SHOWN_KEY, neverShownField, scrubShown, stripNeverShown } from "./audit-modules";

const NEVER = [
  "pin",
  "PIN",
  "cashier_pin",
  "pinCode",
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
