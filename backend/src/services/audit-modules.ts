import type { EntityType } from "../scm/lib/entity-audit";
/** Field names whose value is never shown on any approval or change view, to anyone: bank details, IC / passport numbers, PINs, secrets (baseline: Hookka #1788). */
export const NEVER_SHOWN_KEY =
  /(password|passwd|pwd|hash|salt|secret|token|totp|^otp|_otp|Otp|mfa|2fa|pin(code)?$|pin_?code|passcode|acc_?no|recovery|apikey|api_key|private|\bic\b|icno|ic_no|icnumber|ic_number|nric|mykad|passport|bankacc|bank_acc|bankaccount|bank_account|accountno|account_no|accountnumber|account_number|iban|swift|^bank$|bankdetails|bank_details|bankinfo|bank_info|bankname|bank_name|bankcode|bank_code|bankbranch|bank_branch)/i;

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
  for (const m of text.matchAll(/"([^"\\]{1,80})"\s*:/g)) if (NEVER_SHOWN_KEY.test(m[1])) return HIDDEN_VALUE;
  return text;
}

/** Who may read a module's change history: a flat permission, the HR read, an SCM area (read), pay sight, or Super Admin only. */
export type AuditGate =
  | { kind: "perm"; any: string[] }
  | { kind: "hr" }
  | { kind: "pay" }
  | { kind: "scm"; area: string; pay?: boolean }
  | { kind: "super" };

/** One audit source row's module: the name a person reads, and the gate that opens it. */
export type AuditModule = { module: string; gate: AuditGate };

const SUPER: AuditModule = { module: "security", gate: { kind: "super" } };
const HR: AuditModule = { module: "hr", gate: { kind: "hr" } };
const PAYROLL: AuditModule = { module: "payroll", gate: { kind: "pay" } };
const scm = (module: string, area: string, pay = false): AuditModule => ({ module, gate: { kind: "scm", area, ...(pay ? { pay: true } : {}) } });

/** audit_events.entity_type -> module. Not listed = security (Super Admin only): sign-in, users, roles, positions, companies, connector, agents, settings. */
export const EVENT_MODULES: Record<string, AuditModule> = {
  hr_employee: HR,
  hr_shift_group: HR,
  hr_punch_site: HR,
  hr_public_holiday: HR,
  hr_attendance_settings: HR,
  hr_penalty: PAYROLL,
  hr_period: PAYROLL,
  hr_kpi_tier: PAYROLL,
  hr_kpi_metric: PAYROLL,
  hr_trip_row: PAYROLL,
  hr_trip_month: PAYROLL,
  hr_trip_rate_version: PAYROLL,
  hr_pay_rule_version: PAYROLL,
  project_brand: { module: "projects", gate: { kind: "perm", any: ["projects.read"] } },
  project_finance: { module: "projects", gate: { kind: "perm", any: ["projects.finance.view"] } },
  assr_supplier_return: { module: "service-cases", gate: { kind: "perm", any: ["service_cases.read", "service_cases.manage"] } },
  announcement: { module: "communication", gate: { kind: "perm", any: ["announcements.read", "announcements.write", "announcements.approve"] } },
  memo: { module: "communication", gate: { kind: "perm", any: ["memos.manage"] } },
  so_amendment: scm("sales-orders", "scm.sales.orders"),
};

const ENTITY_GROUPS: [AuditModule, EntityType[]][] = [
  [scm("delivery", "scm.sales.delivery"), ["DELIVERY_ORDER"]],
  [scm("sales-invoices", "scm.sales.invoices"), ["SALES_INVOICE"]],
  [scm("purchasing", "scm.procurement.po"), ["PURCHASE_ORDER", "PURCHASE_RETURN"]],
  [scm("purchasing", "scm.procurement.grn"), ["GRN"]],
  [scm("purchasing", "scm.procurement.pi"), ["PURCHASE_INVOICE"]],
  [scm("products", "scm.procurement.products"), ["PRODUCT_REQUEST"]],
  [scm("inventory", "scm.warehouse.stock_take"), ["STOCK_TAKE"]],
  [scm("inventory", "scm.warehouse.transfers"), ["STOCK_TRANSFER"]],
  [scm("inventory", "scm.warehouse.adjustments"), ["INVENTORY_ADJUSTMENT"]],
  [scm("inventory", "scm.warehouse.inventory"), ["DS_NUMBER"]],
  [scm("consignment", "scm.consignment.orders"), ["CONSIGNMENT_ORDER"]],
  [scm("consignment", "scm.consignment.notes"), ["CONSIGNMENT_NOTE"]],
  [scm("consignment", "scm.consignment.returns"), ["CONSIGNMENT_RETURN"]],
  [scm("consignment", "scm.consignment.po_orders"), ["PC_ORDER"]],
  [scm("consignment", "scm.consignment.po_receives"), ["PC_RECEIVE"]],
  [scm("consignment", "scm.consignment.po_returns"), ["PC_RETURN"]],
  [scm("fleet", "scm.transportation.drivers"), ["LORRY_OFF_ROAD"]],
  [scm("accounting", "scm.finance.accounting"), ["PAYMENT_VOUCHER", "PAYMENT_REQUEST", "OPENING_BALANCE", "GL_ACCOUNT", "CREDIT_NOTE", "DAILY_BANK_START", "DAILY_BANK_RECEIPT", "DAILY_BANK_SKIP", "RECEIPT", "DEBTOR_RECEIPT", "OFFICIAL_RECEIPT"]],
  [scm("payroll", "scm.finance.accounting", true), ["COMMISSION_MONTH"]],
];

/** scm.entity_audit_log.entity_type (scm/lib/entity-audit.ts ENTITY_TYPES, every one mapped: pinned by a test) -> module by the SCM area that lists it. */
export const ENTITY_MODULES: ReadonlyMap<string, AuditModule> = new Map(ENTITY_GROUPS.flatMap(([m, types]) => types.map((t) => [t, m] as const)));

/** The sales-order trail (scm.mfg_so_audit_log) is read with the Sales Orders area. */
export const SALES_ORDER_MODULE: AuditModule = scm("sales-orders", "scm.sales.orders");

/** The module of an audit_events row (by entity_type); unknown or security events are Super Admin only. */
export function eventModuleOf(entityType: string | null | undefined): AuditModule {
  const k = String(entityType ?? "").trim();
  return Object.prototype.hasOwnProperty.call(EVENT_MODULES, k) ? EVENT_MODULES[k] : SUPER;
}

/** The module of an scm.entity_audit_log row; mfg_so_audit_log rows are SALES_ORDER. Unknown = Super Admin only. */
export function entityModuleOf(entityType: string | null | undefined): AuditModule {
  const k = String(entityType ?? "").trim().toUpperCase();
  return k === "SALES_ORDER" ? SALES_ORDER_MODULE : (ENTITY_MODULES.get(k) ?? SUPER);
}

/** The checks a gate needs, bound to one person (the routes pass the ERP's own predicates). */
export type AuditViewer = { superAdmin: boolean; has(perm: string): boolean; hrRead: boolean; pay: boolean; scmReadable(area: string): boolean };

/** Whether this person may read a module's changes: Super Admin always; security nobody else; the rest by the module's read right. */
export function mayReadAudit(m: AuditModule, v: AuditViewer): boolean {
  if (v.superAdmin) return true;
  const g = m.gate;
  if (g.kind === "super") return false;
  if (g.kind === "perm") return g.any.some((p) => v.has(p));
  if (g.kind === "hr") return v.hrRead;
  if (g.kind === "pay") return v.hrRead && v.pay;
  return v.scmReadable(g.area) && (!g.pay || v.pay);
}
