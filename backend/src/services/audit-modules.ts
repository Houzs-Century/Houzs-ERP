/** Field names whose value is never shown on any approval or change view, to anyone: bank details, IC / passport numbers, PINs, secrets (baseline: Hookka #1788). */
export const NEVER_SHOWN_KEY =
  /(password|passwd|pwd|hash|salt|secret|token|totp|^otp|_otp|Otp|mfa|2fa|pin(code)?$|recovery|apikey|api_key|private|\bic\b|icno|ic_no|icnumber|ic_number|nric|mykad|passport|bankacc|bank_acc|bankaccount|bank_account|accountno|account_no|accountnumber|account_number|iban|swift|^bank$|bankdetails|bank_details|bankinfo|bank_info|bankname|bank_name|bankcode|bank_code|bankbranch|bank_branch)/i;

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

/** A shown value (text, or JSON of an object / list) with any never-shown key inside it removed; unparseable text naming one is hidden whole. */
export function scrubShown(text: string): string {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    v = undefined;
  }
  if (v && typeof v === "object") {
    const r = stripNeverShown(v);
    return r.removed.size ? JSON.stringify(r.value) : text;
  }
  for (const m of text.matchAll(/"([^"\\]{1,80})"\s*:/g)) if (NEVER_SHOWN_KEY.test(m[1] ?? "")) return HIDDEN_VALUE;
  return text;
}
