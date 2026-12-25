import { VENUE_DIFFERS_BLOCKS_KEY } from "../scm/lib/fair-binding";
import type { CatalogRoute } from "./mcp-route-catalog";
import type { DocRead } from "./mcp-get-document";

const BANK_KEY = /(^bank|bank_?(acc|account|name|details|info|no|code|branch|ref)|bank$|^iban$|^swift|account_?no$|account_?number$|acctno$|acct_?number$|acc_?no$|beneficiary_?account)/i;

/** A key that names a bank account, bank name or bank reference (an amount in sen, like bankChargeSen, is not one). */
export const isBankKey = (k: string): boolean => BANK_KEY.test(k) && !/_?sen$/i.test(k);

/**
 * The one key per route that names WHICH of the company's own bank or cash ledger accounts money lands in (owner
 * 2026-12-17, as Hookka): a chart-of-accounts code, never a bank account number. The route itself refuses a code
 * that is not an active money account of the company.
 */
export const COMPANY_ACCOUNT_KEYS: Readonly<Record<string, string>> = {
  "POST /api/scm/receipts": "bankAccountCode",
  "PATCH /api/scm/receipts/:id": "bankAccountCode",
  "POST /api/scm/other-debtors/:id/receipts": "bankAccountCode",
  "PATCH /api/scm/other-debtors/receipts/:receiptId": "bankAccountCode",
};

const GL_CODE = /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/;
const EMPTY: ReadonlySet<string> = new Set();
const MAX_DEPTH = 8;

function firstBankKey(v: unknown, allowTop: ReadonlySet<string>, at = "", depth = 0): string | null {
  if (depth > MAX_DEPTH || v === null || typeof v !== "object") return null;
  if (Array.isArray(v)) {
    for (const [i, x] of v.entries()) {
      const hit = firstBankKey(x, EMPTY, `${at}[${i}]`, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const here = at ? `${at}.${k}` : k;
    if (isBankKey(k) && !(depth === 0 && allowTop.has(k))) return here;
    const hit = firstBankKey(x, EMPTY, here, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** The bank fence, every route, at propose and again at confirm: no bank detail at any depth, except the route's company-account code. */
export function bankRefusal(route: CatalogRoute, body: unknown): string | null {
  const rk = `${route.method} ${route.path}`;
  const allow = Object.prototype.hasOwnProperty.call(COMPANY_ACCOUNT_KEYS, rk) ? COMPANY_ACCOUNT_KEYS[rk] : null;
  /* Owner 2026-12-22 (银行资料): on the routes he opened by name - a customer refund, the bank details printed on
     invoices - the bank keys his own card lists are allowed; everywhere else the fence stands. */
  const opened = route.opened ? (route.opensKeys ?? []).filter(isBankKey) : [];
  const hit = firstBankKey(body, new Set([...(allow ? [allow] : []), ...opened]));
  if (hit) return `${hit} cannot be sent through the AI: bank names, account numbers, IBAN / SWIFT and bank references are only entered by the person in the ERP.`;
  if (allow && body && typeof body === "object" && allow in body) {
    const v = (body as Record<string, unknown>)[allow];
    if (typeof v !== "string" || !GL_CODE.test(v.trim())) return `${allow} is the code of one of the company's own bank or cash accounts in the chart of accounts (for example 310-0001), not a bank account number.`;
  }
  return null;
}

/** Where the company's registered money (bank and cash) accounts are read, as the person. */
export const FUND_ACCOUNTS_PATH = "/api/scm/accounting/accounts";

/**
 * The company-account check, at propose AND again before the write (as Hookka's companyAccountError): the code
 * must be one of the company's active money accounts, read as the person, so a wrong one is refused before
 * anyone is asked to approve. Null when the route has no company-account key or the body does not send it.
 */
export async function companyAccountError(read: (path: string, company: string | null) => Promise<DocRead>, route: CatalogRoute, body: unknown, company: string | null): Promise<string | null> {
  const rk = `${route.method} ${route.path}`;
  const key = Object.prototype.hasOwnProperty.call(COMPANY_ACCOUNT_KEYS, rk) ? COMPANY_ACCOUNT_KEYS[rk] : null;
  if (!key || !body || typeof body !== "object" || !(key in body)) return null;
  const code = String((body as Record<string, unknown>)[key] ?? "").trim();
  const r = await read(FUND_ACCOUNTS_PATH, company);
  if (!r.ok) return `${key} could not be checked against the company's bank and cash accounts (you may not open the chart of accounts). Do it in the ERP.`;
  const list = (r.value && typeof r.value === "object" ? (r.value as { accounts?: unknown }).accounts : null) ?? [];
  const rows = Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
  const hit = rows.find((a) => String(a.account_code ?? "") === code);
  if (!hit || hit.acc_money !== true || hit.is_active !== true) return `${key} ${code.slice(0, 20)} is not one of this company's active bank or cash accounts. Pick one from the chart of accounts.`;
  return null;
}

const SETTINGS_PATH = /\/(settings|config)(\/|$)|-(settings|config)(\/|$)/i;
const SETTINGS_NEVER = /(mcp|secret|token|password|passwd|totp|2fa|otp|pin$|api[_-]?key|webhook|oauth|smtp|email|credential|permission|role|access|auth|session|login|bank)/i;

/**
 * The settings the AI may change (owner 2026-12-17, as Hookka's kv allowlist): every other settings or config
 * route is refused, and so is any key outside `keys`. Attendance anti-fraud switches, bank files, email and the
 * connector's own switches are never on it.
 */
export const SETTINGS_ALLOWLIST: Readonly<Record<string, { keys?: readonly string[] }>> = {
  "PUT /api/assr/settings": {},
  "POST /api/hr/kpi/config/seed-default": {},
  "PATCH /api/scm/hr/config": {},
  "POST /api/scm/accounting/commission-release/settings": {},
  "POST /api/scm/accounting/reports/performance/settings": {},
  "PUT /api/scm/accounting/todo/settings": {},
  "POST /api/scm/deposit-invoices/settings": {},
  "POST /api/scm/maintenance-config/changes": {},
  "POST /api/scm/maintenance-config/sofa-compartments/rename": {},
  "PATCH /api/scm/so-settings/:key": { keys: ["pos_product_remark", VENUE_DIFFERS_BLOCKS_KEY] },
};

/** Is this catalog route a settings or config route? */
/** Settings that do not say "settings" in their path (review 2026-12-17): the account roles (default banks, customer deposits) and document numbering. */
export const SETTINGS_ALSO: ReadonlySet<string> = new Set(["PUT /api/scm/accounting/roles/BANK_DEFAULT", "PUT /api/scm/accounting/roles/BANK_PAY_DEFAULT", "PUT /api/scm/accounting/roles/CUSTOMER_DEPOSITS", "PUT /api/scm/accounting/numbering"]);

export const isSettingsRoute = (route: CatalogRoute): boolean => SETTINGS_PATH.test(route.path) || SETTINGS_ALSO.has(`${route.method} ${route.path}`);

/** The settings fence, at propose and again at confirm: only allowlisted settings routes, only allowlisted keys. */
export function settingsRefusal(route: CatalogRoute, params: Record<string, string>): string | null {
  if (!isSettingsRoute(route)) return null;
  const why = "a setting outside the AI allowlist (sign-in, access, attendance checks, email, bank files and the AI Connector's own switches are never changed through it). Change it in the ERP.";
  const k = `${route.method} ${route.path}`;
  const spec = Object.prototype.hasOwnProperty.call(SETTINGS_ALLOWLIST, k) ? SETTINGS_ALLOWLIST[k] : undefined;
  if (!spec || SETTINGS_NEVER.test(route.path)) return `${route.method} ${route.path} is ${why}`;
  const values = Object.values(params);
  if (spec.keys && !values.every((v) => spec.keys?.includes(v) && !SETTINGS_NEVER.test(v))) return `The setting "${values.join("/").slice(0, 60)}" is ${why}`;
  return null;
}
