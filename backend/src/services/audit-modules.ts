/** Field names whose value is never shown on any approval or change view, to anyone: bank accounts, IC / passport numbers, secrets. */
export const NEVER_SHOWN_KEY = /(bank_?acc(ount)?(_?no|_?number)?|account_?no|acc_?no|iban|swift|ic_?no|nric|mykad|passport|password|passcode|secret|token|api_?key|pin_?(code|hash)|totp|otp_)/i;

/** The text shown in place of a value the viewer may not read. */
export const HIDDEN_VALUE = "hidden (no access)";

/** A copy without any never-shown field, at any depth; `removed` names what was taken out. */
export function stripNeverShown(v: unknown): { value: unknown; removed: Set<string> } {
  const removed = new Set<string>();
  const walk = (x: unknown, depth: number): unknown => {
    if (depth > 40) return null;
    if (Array.isArray(x)) return x.map((y) => walk(y, depth + 1));
    if (x && typeof x === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(x as Record<string, unknown>)) {
        if (NEVER_SHOWN_KEY.test(k)) {
          removed.add(k);
          continue;
        }
        out[k] = walk(val, depth + 1);
      }
      return out;
    }
    return x;
  };
  return { value: walk(v, 0), removed };
}

/** Is this field name (as a person reads it, "Bank Account No" or bank_account_no) never shown? */
export const neverShownField = (field: string): boolean => NEVER_SHOWN_KEY.test(field.replace(/\s+/g, "_")) || NEVER_SHOWN_KEY.test(field.replace(/\s+/g, ""));
