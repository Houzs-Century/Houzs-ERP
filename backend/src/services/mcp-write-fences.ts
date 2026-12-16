import { VENUE_DIFFERS_BLOCKS_KEY } from "../scm/lib/fair-binding";
import type { CatalogRoute } from "./mcp-route-catalog";

const BANK_KEY = /(^bank|bank_?(acc|account|name|details|info|no|code|branch|ref)|^iban$|^swift|account_?no$|account_?number$|acctno$|acct_?number$)/i;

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
const MAX_DEPTH = 8;

function firstBankKey(v: unknown, allowTop: string | null, at = "", depth = 0): string | null {
  if (depth > MAX_DEPTH || v === null || typeof v !== "object") return null;
  if (Array.isArray(v)) {
    for (const [i, x] of v.entries()) {
      const hit = firstBankKey(x, null, `${at}[${i}]`, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const here = at ? `${at}.${k}` : k;
    if (isBankKey(k) && !(depth === 0 && k === allowTop)) return here;
    const hit = firstBankKey(x, null, here, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** The bank fence, every route, at propose and again at confirm: no bank detail at any depth, except the route's company-account code. */
export function bankRefusal(route: CatalogRoute, body: unknown): string | null {
  const rk = `${route.method} ${route.path}`;
  const allow = Object.prototype.hasOwnProperty.call(COMPANY_ACCOUNT_KEYS, rk) ? COMPANY_ACCOUNT_KEYS[rk] : null;
  const hit = firstBankKey(body, allow);
  if (hit) return `${hit} cannot be sent through the AI: bank names, account numbers, IBAN / SWIFT and bank references are only entered by the person in the ERP.`;
  if (allow && body && typeof body === "object" && allow in body) {
    const v = (body as Record<string, unknown>)[allow];
    if (typeof v !== "string" || !GL_CODE.test(v.trim())) return `${allow} is the code of one of the company's own bank or cash accounts in the chart of accounts (for example 310-0001), not a bank account number.`;
  }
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
export const isSettingsRoute = (route: CatalogRoute): boolean => SETTINGS_PATH.test(route.path);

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
