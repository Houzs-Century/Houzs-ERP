import { Hono } from "hono";
import type { Env } from "../types";
import { getSupabaseService, isSupabaseConfigured } from "../db/supabase";
import { escapeForOr, phoneSearchOrParts } from "../scm/lib/postgrest-search";
import { normalizePhone } from "../scm/shared/phone";
import {
  activeCompanySql,
  allowedCompaniesSql,
  scopeToCompany,
  type CompanyScopeCtx,
} from "../scm/lib/companyScope";
import { assrCompanySql, assrVisibilityScope, canAccessServiceCases } from "./assr";
import { inArm, poIdsForSoDocNos, soDocNosByRef } from "../scm/lib/so-ref-search";
import { initialsLikes } from "../services/projects";
import { scmDoorReadable, type ScmDoor } from "../scm/middleware/area-guard";
import { canViewAllSales, canViewAllSalesOrders } from "../scm/lib/houzs-perms";
import { applySoScope, resolveSalesScopeIds } from "../scm/lib/salesScope";
import type { AuthUser } from "../services/auth";
import { meetsLevel } from "../services/pageAccess";
import { hasPermission } from "../services/permissions";
import { isSalesDirectorUser } from "../services/pmsAccess";
import { NOTE_KIND_WORD } from "../acc/credit-notes";
import { salesOrderRefOf } from "../../../shared/src/lib/customer-ref";

function projectWordSearch(q: string): { sql: string; binds: string[] } {
  const binds: string[] = [];
  const arm = (like: string, cols: string[]) => cols.map((col) => { binds.push(like); return `${col} LIKE ?${binds.length}`; });
  const arms = q.trim().split(/\s+/).filter(Boolean).flatMap((word) => {
    const like = searchPattern(word);
    if (like === null) return [];
    return [`(${[...arm(like, ["code", "name", "venue", "organizer", "brand"]), ...initialsLikes(word).flatMap((p) => arm(p, ["venue"]))].join(" OR ")})`];
  });
  return { sql: arms.join(" AND "), binds };
}


const app = new Hono<{ Bindings: Env }>();

const PER_SOURCE_LIMIT = 6;

type HitType =
  | "project"
  | "assr_case"
  | "user"
  | "sales_order"
  | "product"
  | "purchase_order"
  | "grn"
  | "delivery_order"
  | "sales_invoice"
  | "purchase_invoice"
  | "supplier"
  | "customer"
  | "credit_note"
  | "receipt"
  | "delivery_return"
  | "payment_voucher"
  | "pc_order"
  | "pc_receive"
  | "pc_return"
  | "consignment_order"
  | "consignment_note"
  | "consignment_return"
  | "ds_number";

type ScmType = Exclude<HitType, "project" | "assr_case" | "user">;

const plain = (area: string): ScmDoor => ({ area, inheritsFrom: null, salesPass: false, openRead: false });

/** The read door of each source's own list, as scm/index.ts mounts it. */
export const DOOR_OF: Record<ScmType, ScmDoor> = {
  sales_order: { ...plain("scm.sales.orders"), salesPass: true },
  product: { ...plain("scm.procurement.products"), openRead: true },
  purchase_order: plain("scm.procurement.po"),
  grn: plain("scm.procurement.grn"),
  delivery_order: { area: "scm.sales.delivery", inheritsFrom: "scm.sales.orders", salesPass: true, openRead: false },
  sales_invoice: { area: "scm.sales.invoices", inheritsFrom: "scm.sales.orders", salesPass: true, openRead: false },
  purchase_invoice: plain("scm.procurement.pi"),
  supplier: plain("scm.procurement.suppliers"),
  customer: plain("scm.finance.accounting"),
  credit_note: plain("scm.finance.accounting"),
  receipt: plain("scm.finance.accounting"),
  delivery_return: plain("scm.sales.returns"),
  payment_voucher: plain("scm.finance.accounting"),
  pc_order: plain("scm.consignment.po_orders"),
  pc_receive: plain("scm.consignment.po_receives"),
  pc_return: plain("scm.consignment.po_returns"),
  consignment_order: plain("scm.consignment.orders"),
  consignment_note: plain("scm.consignment.notes"),
  consignment_return: plain("scm.consignment.returns"),
  ds_number: plain("scm.warehouse.inventory"),
};

const SCM_TYPES = Object.keys(DOOR_OF) as ScmType[];

/** Which SCM sources this caller could open. No user (a headless job) gets none. */
export function openableTypes(user: AuthUser | null): Set<ScmType> {
  return new Set(SCM_TYPES.filter((t) => scmDoorReadable(user, DOOR_OF[t])));
}

const callerOf = (c: CompanyScopeCtx) => (c.get("user") as AuthUser | undefined) ?? null;

type Rows = PromiseLike<{ data: unknown; error: unknown }>;
type SalesType = "sales_order" | "delivery_order" | "sales_invoice" | "delivery_return" | "consignment_order";
type OwnRows = (type: SalesType) => Promise<<Q>(q: Q) => Q>;

/** The same own-and-downline rule each sales list applies to its rows. */
function ownRowsOf(user: AuthUser, env: Env, sb: ReturnType<typeof getSupabaseService>): OwnRows {
  const me = { get: () => user };
  let mine: Promise<string[] | null> | undefined;
  return async (type) => {
    const all = type === "sales_order" ? canViewAllSalesOrders(me) : canViewAllSales(me);
    const ids = all ? null : await (mine ??= resolveSalesScopeIds(sb, env, user.id, false));
    return <Q>(q: Q): Q => {
      if (ids === null) return q;
      return type === "sales_order" ? applySoScope(q, ids) : (q as { in(col: string, v: string[]): Q }).in("salesperson_id", ids);
    };
  };
}

/** Members the caller may look up: the Team list's own rule. Null means none. */
function memberSql(user: AuthUser | null): string | null {
  if (user === null) return null;
  if (hasPermission(user.permissions_set, "users.read")) return "";
  if (!isSalesDirectorUser(user)) return null;
  const dept = Number(user.department_id);
  if (!Number.isInteger(dept) || dept <= 0) return ` AND u.id = ${Number(user.id)}`;
  return ` AND (u.department_id = ${dept} OR u.id IN (SELECT user_id FROM user_departments WHERE department_id = ${dept}))`;
}

const canOpenProjects = (user: AuthUser | null) =>
  user !== null && (hasPermission(user.permissions_set, "*") || meetsLevel(user.page_access["projects.list"] ?? "none", "partial"));

/**
 * What the search could not read. Empty on a healthy search; a source lands
 * here when PostgREST rejected or the promise rejected outright. The client
 * uses it to distinguish "nothing matched" from "we could not look".
 */
export interface GlobalSearchResult {
  hits: Hit[];
  degraded: HitType[];
}

interface Hit {
  type: HitType;
  id: string | number;
  title: string;
  subtitle?: string | null;
  date?: string | null;
  status?: string | null;
  link: string;
}

export function searchPattern(raw: string, postgrest = false): string | null {
  const typed = raw.replace(/[%_*]/g, "").trim();
  if (!typed.replace(/[,(){}\s]/g, "")) return null;
  const term = postgrest ? escapeForOr(typed) : typed;
  return [...term].length === 1 ? `${term}%` : `%${term}%`;
}

/** The SO phone arms of the top search bar. Phones are stored E.164
 *  ("+60123456789"), so "012-345 6789" as staff type it never substring-matched;
 *  the SO / DO / SI lists' own normaliser adds the bare-digit E.164 arm. A
 *  one-key prefix search (no leading %) stays a single raw arm. */
export function soPhoneArms(raw: string, wildcard: string): string[] {
  if (!wildcard.startsWith("%")) return [`phone.ilike.${wildcard}`];
  return phoneSearchOrParts(wildcard.slice(1, -1), raw, normalizePhone);
}


/**
 * The search itself, callable WITHOUT the HTTP layer. The route below is a thin
 * wrapper; the ERP Assistant's `search_erp` tool calls this SAME function, so it
 * gets IDENTICAL company scoping. companyScope.ts blesses exactly this: its
 * helpers take a bare `{ get }` precisely so a headless caller (a background job,
 * an agent) scopes through ONE implementation instead of re-deriving the
 * predicate — the cross-company leak a local copy would invite. Returns match
 * METADATA only (no record contents, no money); every source is company-scoped;
 * never throws on the SCM side — a failed SCM source is named in `degraded`
 * instead, so the caller can tell an empty result from an unread one.
 */
export async function runGlobalSearch(
  c: CompanyScopeCtx,
  env: Env,
  raw: string,
): Promise<GlobalSearchResult> {
  const pat = searchPattern(raw);
  if (!pat) return { hits: [], degraded: [] };

  const hits: Hit[] = [];
  const degraded: HitType[] = [];

  const projectCoSql = activeCompanySql(c);
  const assrCoSql = assrCompanySql(c);

  const user = callerOf(c);
  const members = memberSql(user);
  const casesOpen = user !== null && canAccessServiceCases(c, user, ["service_cases.read"]);
  const caseRows = casesOpen ? (await assrVisibilityScope({ get: () => user, env }))("assr_cases.").sql : "";
  const none = { results: [] };

  const projectWords = projectWordSearch(raw);
  const [projectRows, assrRows, userRows] = await Promise.all([
    !canOpenProjects(user) ? none : env.DB.prepare(
      `SELECT id, code, name, stage, start_date
         FROM projects
        WHERE archived_at IS NULL
          AND ${projectWords.sql}${projectCoSql}
        ORDER BY start_date DESC NULLS LAST, id DESC
        LIMIT ${PER_SOURCE_LIMIT}`
    )
      .bind(...projectWords.binds)
      .all<{
        id: number;
        code: string;
        name: string;
        stage: string | null;
        start_date: string | null;
      }>(),

    !casesOpen ? none : env.DB.prepare(
      `SELECT id, assr_no, customer_name, complaint_issue, status, complained_date
         FROM assr_cases
        WHERE archived_at IS NULL
          AND (assr_no LIKE ?1 OR customer_name LIKE ?1 OR phone LIKE ?1
               OR complaint_issue LIKE ?1 OR doc_no LIKE ?1 OR po_no LIKE ?1 OR ref_no LIKE ?1)${assrCoSql}${caseRows}
        ORDER BY complained_date DESC NULLS LAST, id DESC
        LIMIT ${PER_SOURCE_LIMIT}`
    )
      .bind(pat)
      .all<{
        id: number;
        assr_no: string;
        customer_name: string | null;
        complaint_issue: string | null;
        status: string;
        complained_date: string | null;
      }>(),

    members === null ? none : env.DB.prepare(
      `SELECT u.id, u.name, u.email, u.user_type, r.name AS role_name
         FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
        WHERE COALESCE(u.status, 'active') != 'disabled'
          AND (u.name LIKE ?1 OR u.email LIKE ?1 OR r.name LIKE ?1)${members}
        ORDER BY u.name ASC
        LIMIT ${PER_SOURCE_LIMIT}`
    )
      .bind(pat)
      .all<{
        id: number;
        name: string;
        email: string;
        user_type: string | null;
        role_name: string | null;
      }>(),
  ]);

  for (const r of projectRows.results ?? []) {
    const code = pick(r, "code");
    const name = pick(r, "name");
    hits.push({
      type: "project",
      id: r.id,
      title: [code, name].filter(Boolean).join(" · ") || name || String(r.id),
      subtitle: pick(r, "stage"),
      date: pick(r, "start_date"),
      link: `/projects?focus=${r.id}`,
    });
  }

  for (const r of assrRows.results ?? []) {
    hits.push({
      type: "assr_case",
      id: r.id,
      title: pick(r, "assr_no") ?? String(r.id),
      subtitle:
        [pick(r, "customer_name"), pick(r, "complaint_issue")].filter(Boolean).join(" · ") ||
        pick(r, "status"),
      date: pick(r, "complained_date"),
      status: pick(r, "status"),
      link: `/assr?focus=${r.id}`,
    });
  }

  for (const r of userRows.results ?? []) {
    hits.push({
      type: "user",
      id: r.id,
      title: pick(r, "name") ?? str(r.email) ?? String(r.id),
      subtitle: [pick(r, "role_name"), pick(r, "email")].filter(Boolean).join(" · "),
      link: `/team?focus=${r.id}`,
    });
  }

  await appendScmHits(c, env, raw, hits, degraded);

  return { hits, degraded };
}

app.get("/", async (c) => {
  const raw = (c.req.query("q") || "").trim();
  const { hits, degraded } = await runGlobalSearch(c, c.env, raw);
  return c.json({ q: raw, hits, degraded });
});

async function appendScmHits(
  c: CompanyScopeCtx,
  env: Env,
  raw: string,
  hits: Hit[],
  degraded: HitType[],
): Promise<void> {
  if (!isSupabaseConfigured(env)) return;
  const wildcard = searchPattern(raw, true);
  if (!wildcard) return;

  const user = callerOf(c);
  const can = openableTypes(user);
  if (user === null || can.size === 0) return;

  let sb: ReturnType<typeof getSupabaseService>;
  try {
    sb = getSupabaseService(env);
  } catch (e) {
    console.warn("[search] SCM client unavailable:", (e as Error)?.message ?? e);
    degraded.push(...can);
    return;
  }

  let soRefDocNos: string[] = [];
  let soRefPoIds: string[] = [];
  const refSources: ScmType[] = ["purchase_order", "delivery_order", "sales_invoice"];
  if (wildcard.startsWith("%") && refSources.some((t) => can.has(t))) {
    try {
      soRefDocNos = await soDocNosByRef(sb, c, raw);
      soRefPoIds = await poIdsForSoDocNos(sb, soRefDocNos);
    } catch (e) {
      console.warn("[search] SO reference lookup failed:", e instanceof Error ? e.message : e);
    }
  }

  const soQuery = sb
    .from("mfg_sales_orders")
    .select("doc_no, debtor_name, phone, ref, customer_so_no, so_date, branding, status")
    .or(
      [
        `doc_no.ilike.${wildcard}`, `debtor_name.ilike.${wildcard}`,
        `ref.ilike.${wildcard}`, `customer_so_no.ilike.${wildcard}`,
        ...soPhoneArms(raw, wildcard),
      ].join(",")
    );
  const prodQuery = sb
    .from("mfg_products")
    .select("id, code, name, description, sell_price_sen")
    .eq("status", "ACTIVE")
    .or(`code.ilike.${wildcard},name.ilike.${wildcard},description.ilike.${wildcard}`);

  const poQuery = sb
    .from("purchase_orders")
    .select("id, po_number, po_date, notes, status, supplier:suppliers(name)")
    .or([`po_number.ilike.${wildcard}`, `notes.ilike.${wildcard}`, ...inArm("id", soRefPoIds)].join(","));
  const grnQuery = sb
    .from("grns")
    .select(
      "id, grn_number, received_at, delivery_note_ref, status, " +
        "supplier:suppliers(name), purchase_order:purchase_orders(po_number)"
    )
    .or(
      `grn_number.ilike.${wildcard},delivery_note_ref.ilike.${wildcard},` +
        `notes.ilike.${wildcard}`
    );
  const doQuery = sb
    .from("delivery_orders")
    .select("id, do_number, do_date, debtor_name, so_doc_no, ref, status")
    .or(
      [`do_number.ilike.${wildcard}`, `so_doc_no.ilike.${wildcard}`,
        `debtor_name.ilike.${wildcard}`, `ref.ilike.${wildcard}`, ...inArm("so_doc_no", soRefDocNos)].join(",")
    );
  const siQuery = sb
    .from("sales_invoices")
    .select("id, invoice_number, invoice_date, debtor_name, so_doc_no, ref, status")
    .or(
      [`invoice_number.ilike.${wildcard}`, `so_doc_no.ilike.${wildcard}`,
        `debtor_name.ilike.${wildcard}`, `ref.ilike.${wildcard}`, ...inArm("so_doc_no", soRefDocNos)].join(",")
    );
  const piQuery = sb
    .from("purchase_invoices")
    .select("id, invoice_number, invoice_date, supplier_invoice_ref, status, supplier:suppliers(name)")
    .or(
      `invoice_number.ilike.${wildcard},supplier_invoice_ref.ilike.${wildcard},` +
        `notes.ilike.${wildcard}`
    );

  const own = ownRowsOf(user, env, sb);
  const run = async (type: ScmType, q: () => Rows | Promise<Rows>) => (can.has(type) ? await q() : { data: [], error: null });
  const newer = appendNewerScmHits(c, sb, wildcard, hits, degraded, own);
  const consignment = appendConsignmentHits(c, sb, wildcard, hits, degraded, own);
  const ds = appendDsHits(c, sb, wildcard, hits, degraded);
  const [soRes, prodRes, poRes, grnRes, doRes, siRes, piRes] = await Promise.allSettled([
    run("sales_order", async () => (await own("sales_order"))(scopeToCompany(soQuery, c)).order("so_date", { ascending: false }).limit(PER_SOURCE_LIMIT)),
    run("product", () => scopeToCompany(prodQuery, c).order("code", { ascending: true }).limit(PER_SOURCE_LIMIT)),
    run("purchase_order", () => scopeToCompany(poQuery, c).order("po_date", { ascending: false }).limit(PER_SOURCE_LIMIT)),
    run("grn", () => scopeToCompany(grnQuery, c).order("received_at", { ascending: false }).limit(PER_SOURCE_LIMIT)),
    run("delivery_order", async () => (await own("delivery_order"))(scopeToCompany(doQuery, c)).order("do_date", { ascending: false }).limit(PER_SOURCE_LIMIT)),
    run("sales_invoice", async () => (await own("sales_invoice"))(scopeToCompany(siQuery, c)).order("invoice_date", { ascending: false }).limit(PER_SOURCE_LIMIT)),
    run("purchase_invoice", () => scopeToCompany(piQuery, c).order("invoice_date", { ascending: false }).limit(PER_SOURCE_LIMIT)),
  ]);

  for (const r of sourceRows(soRes, "sales_order", degraded)) {
    const docNo = String(r.doc_no ?? "");
    if (!docNo) continue;
    hits.push({
      type: "sales_order",
      id: docNo,
      title: docNo,
      subtitle:
        [str(r.debtor_name), str(r.branding), salesOrderRefOf(r)].filter(Boolean).join(" · ") ||
        str(r.phone),
      date: str(r.so_date),
      status: str(r.status),
      link: `/scm/sales-orders/${encodeURIComponent(docNo)}`,
    });
  }

  for (const r of sourceRows(prodRes, "product", degraded)) {
    const code = str(r.code);
    if (!code) continue;
    hits.push({
      type: "product",
      id: code,
      title: [code, str(r.name)].filter(Boolean).join(" · ") || code,
      subtitle: str(r.description),
      date: null,
      link: `/scm/products?focus=${encodeURIComponent(code)}`,
    });
  }

  for (const r of sourceRows(poRes, "purchase_order", degraded)) {
    const id = str(r.id);
    const docNo = str(r.po_number);
    if (!id || !docNo) continue;
    hits.push({
      type: "purchase_order",
      id,
      title: docNo,
      subtitle: [embedField(r.supplier, "name"), str(r.notes)].filter(Boolean).join(" · "),
      date: str(r.po_date),
      status: str(r.status),
      link: `/scm/purchase-orders/${encodeURIComponent(id)}`,
    });
  }

  for (const r of sourceRows(grnRes, "grn", degraded)) {
    const id = str(r.id);
    const docNo = str(r.grn_number);
    if (!id || !docNo) continue;
    const poNo = embedField(r.purchase_order, "po_number");
    hits.push({
      type: "grn",
      id,
      title: docNo,
      subtitle:
        [embedField(r.supplier, "name"), poNo ? `PO ${poNo}` : null, str(r.delivery_note_ref)]
          .filter(Boolean)
          .join(" · "),
      date: str(r.received_at),
      status: str(r.status),
      link: `/scm/grns/${encodeURIComponent(id)}`,
    });
  }

  for (const r of sourceRows(doRes, "delivery_order", degraded)) {
    const id = str(r.id);
    const docNo = str(r.do_number);
    if (!id || !docNo) continue;
    const soNo = str(r.so_doc_no);
    hits.push({
      type: "delivery_order",
      id,
      title: docNo,
      subtitle:
        [str(r.debtor_name), soNo ? `SO ${soNo}` : null, str(r.ref)].filter(Boolean).join(" · "),
      date: str(r.do_date),
      status: str(r.status),
      link: `/scm/delivery-orders/${encodeURIComponent(id)}`,
    });
  }

  for (const r of sourceRows(siRes, "sales_invoice", degraded)) {
    const id = str(r.id);
    const docNo = str(r.invoice_number);
    if (!id || !docNo) continue;
    const soNo = str(r.so_doc_no);
    hits.push({
      type: "sales_invoice",
      id,
      title: docNo,
      subtitle:
        [str(r.debtor_name), soNo ? `SO ${soNo}` : null, str(r.ref)].filter(Boolean).join(" · "),
      date: str(r.invoice_date),
      status: str(r.status),
      link: `/scm/sales-invoices/${encodeURIComponent(id)}`,
    });
  }

  for (const r of sourceRows(piRes, "purchase_invoice", degraded)) {
    const id = str(r.id);
    const docNo = str(r.invoice_number);
    if (!id || !docNo) continue;
    hits.push({
      type: "purchase_invoice",
      id,
      title: docNo,
      subtitle:
        [embedField(r.supplier, "name"), str(r.supplier_invoice_ref)]
          .filter(Boolean)
          .join(" · "),
      date: str(r.invoice_date),
      status: str(r.status),
      link: `/scm/purchase-invoices/${encodeURIComponent(id)}`,
    });
  }
  await newer;
  await consignment;
  await ds;
}

async function appendNewerScmHits(
  c: CompanyScopeCtx,
  sb: ReturnType<typeof getSupabaseService>,
  w: string,
  hits: Hit[],
  degraded: HitType[],
  own: OwnRows,
): Promise<void> {
  const can = openableTypes(callerOf(c));
  const skip = Promise.resolve({ data: [], error: null });
  const run = (type: ScmType, q: () => Rows | Promise<Rows>) => (can.has(type) ? q() : skip);

  const [supRes, custRes, noteRes, rcptRes, drcptRes, drRes, pvRes] = await Promise.allSettled([
    run("supplier", () => scopeToCompany(
      sb.from("suppliers").select("id, code, name, contact_person, status")
        .or(`code.ilike.${w},name.ilike.${w},contact_person.ilike.${w}`), c,
    ).order("name", { ascending: true }).limit(PER_SOURCE_LIMIT)),
    run("customer", () => scopeToCompany(
      sb.from("acc_debtors").select("id, code, name, phone, is_active")
        .or(`code.ilike.${w},name.ilike.${w},phone.ilike.${w}`), c,
    ).order("name", { ascending: true }).limit(PER_SOURCE_LIMIT)),
    run("credit_note", () => scopeToCompany(
      sb.from("acc_credit_notes").select("id, note_number, kind, party_name, so_doc_no, note_date, status")
        .or(`note_number.ilike.${w},party_name.ilike.${w},so_doc_no.ilike.${w}`), c,
    ).order("note_date", { ascending: false }).limit(PER_SOURCE_LIMIT)),
    run("receipt", () => scopeToCompany(
      sb.from("acc_receipts").select("id, receipt_number, payer_name, receipt_date, status")
        .or(`receipt_number.ilike.${w},payer_name.ilike.${w}`), c,
    ).order("receipt_date", { ascending: false }).limit(PER_SOURCE_LIMIT)),
    run("receipt", () => scopeToCompany(
      sb.from("acc_debtor_receipts").select("id, receipt_number, receipt_date, status, debtor:acc_debtors(name)")
        .ilike("receipt_number", w), c,
    ).order("receipt_date", { ascending: false }).limit(PER_SOURCE_LIMIT)),
    run("delivery_return", async () => (await own("delivery_return"))(scopeToCompany(
      sb.from("delivery_returns").select("id, return_number, do_doc_no, debtor_name, return_date, status")
        .or(`return_number.ilike.${w},do_doc_no.ilike.${w},debtor_name.ilike.${w}`), c,
    )).order("return_date", { ascending: false }).limit(PER_SOURCE_LIMIT)),
    run("payment_voucher", () => scopeToCompany(
      sb.from("payment_vouchers").select("id, pv_number, payee_name, bill_ref, voucher_date, status")
        .or(`pv_number.ilike.${w},payee_name.ilike.${w},bill_ref.ilike.${w}`), c,
    ).order("voucher_date", { ascending: false }).limit(PER_SOURCE_LIMIT)),
  ]);

  for (const r of sourceRows(supRes, "supplier", degraded)) {
    const id = str(r.id);
    if (!id) continue;
    hits.push({
      type: "supplier",
      id,
      title: [str(r.code), str(r.name)].filter(Boolean).join(" · ") || id,
      subtitle: str(r.contact_person),
      status: str(r.status),
      link: `/scm/suppliers/${encodeURIComponent(id)}`,
    });
  }

  for (const r of sourceRows(custRes, "customer", degraded)) {
    const id = str(r.id);
    if (!id) continue;
    hits.push({
      type: "customer",
      id,
      title: [str(r.code), str(r.name)].filter(Boolean).join(" · ") || id,
      subtitle: str(r.phone),
      status: r.is_active === false ? "INACTIVE" : "ACTIVE",
      link: `/scm/other-debtors/${encodeURIComponent(id)}`,
    });
  }

  for (const r of sourceRows(noteRes, "credit_note", degraded)) {
    const id = str(r.id);
    const no = str(r.note_number);
    if (!id || !no) continue;
    const so = str(r.so_doc_no);
    hits.push({
      type: "credit_note",
      id,
      title: no,
      subtitle: [(NOTE_KIND_WORD as Record<string, string>)[str(r.kind) ?? ""] ?? str(r.kind), str(r.party_name), so ? `SO ${so}` : null]
        .filter(Boolean).join(" · "),
      date: str(r.note_date),
      status: str(r.status),
      link: `/scm/credit-notes/${encodeURIComponent(id)}`,
    });
  }

  const receipts = [
    ...sourceRows(rcptRes, "receipt", degraded).map((r) => ({
      r, payer: str(r.payer_name), link: `/scm/receipts/sundry/${encodeURIComponent(String(r.id))}`,
    })),
    ...sourceRows(drcptRes, "receipt", degraded).map((r) => ({
      r, payer: embedField(r.debtor, "name"), link: `/scm/receipts/debtor/${encodeURIComponent(String(r.id))}`,
    })),
  ]
    .filter(({ r }) => str(r.id) && str(r.receipt_number))
    .sort((a, b) => String(b.r.receipt_date ?? "").localeCompare(String(a.r.receipt_date ?? "")))
    .slice(0, PER_SOURCE_LIMIT);
  for (const { r, payer, link } of receipts) {
    hits.push({
      type: "receipt",
      id: String(r.id),
      title: String(r.receipt_number),
      subtitle: payer,
      date: str(r.receipt_date),
      status: str(r.status),
      link,
    });
  }

  for (const r of sourceRows(drRes, "delivery_return", degraded)) {
    const id = str(r.id);
    const no = str(r.return_number);
    if (!id || !no) continue;
    const doNo = str(r.do_doc_no);
    hits.push({
      type: "delivery_return",
      id,
      title: no,
      subtitle: [str(r.debtor_name), doNo ? `DO ${doNo}` : null].filter(Boolean).join(" · "),
      date: str(r.return_date),
      status: str(r.status),
      link: `/scm/delivery-returns/${encodeURIComponent(id)}`,
    });
  }

  for (const r of sourceRows(pvRes, "payment_voucher", degraded)) {
    const id = str(r.id);
    const no = str(r.pv_number);
    if (!id || !no) continue;
    hits.push({
      type: "payment_voucher",
      id,
      title: no,
      subtitle: [str(r.payee_name), str(r.bill_ref)].filter(Boolean).join(" · "),
      date: str(r.voucher_date),
      status: str(r.status),
      link: `/scm/payment-vouchers/${encodeURIComponent(id)}`,
    });
  }
}

type ConsignmentSource = {
  type: ScmType;
  table: string;
  cols: string;
  docNo: string;
  date: string;
  party: (r: Record<string, unknown>) => string | null;
  link: (r: Record<string, unknown>) => string | null;
};

const byId = (base: string) => (r: Record<string, unknown>) => {
  const id = str(r.id);
  return id ? `${base}/${encodeURIComponent(id)}` : null;
};
const supplierName = (r: Record<string, unknown>) => embedField(r.supplier, "name");
const debtorName = (r: Record<string, unknown>) => str(r.debtor_name);

/** The six consignment documents, found by their document number. */
export const CONSIGNMENT_SOURCES: readonly ConsignmentSource[] = [
  { type: "pc_order", table: "purchase_consignment_orders", cols: "id, pc_number, po_date, status, supplier:suppliers(name)", docNo: "pc_number", date: "po_date", party: supplierName, link: byId("/scm/purchase-consignment-orders") },
  { type: "pc_receive", table: "purchase_consignment_receives", cols: "id, receive_number, received_at, status, supplier:suppliers(name)", docNo: "receive_number", date: "received_at", party: supplierName, link: byId("/scm/purchase-consignment-receives") },
  { type: "pc_return", table: "purchase_consignment_returns", cols: "id, return_number, return_date, status, supplier:suppliers(name)", docNo: "return_number", date: "return_date", party: supplierName, link: byId("/scm/purchase-consignment-returns") },
  { type: "consignment_order", table: "consignment_sales_orders", cols: "doc_no, so_date, status, debtor_name", docNo: "doc_no", date: "so_date", party: debtorName, link: (r) => { const no = str(r.doc_no); return no ? `/scm/consignment-orders/${encodeURIComponent(no)}` : null; } },
  { type: "consignment_note", table: "consignment_delivery_orders", cols: "id, do_number, do_date, status, debtor_name", docNo: "do_number", date: "do_date", party: debtorName, link: byId("/scm/consignment-notes") },
  { type: "consignment_return", table: "consignment_delivery_returns", cols: "id, return_number, return_date, status, debtor_name", docNo: "return_number", date: "return_date", party: debtorName, link: byId("/scm/consignment-returns") },
];

/** DS numbers (owner 2026-12-15): typing DS015 or 2990-DS015 finds the piece. */
export async function appendDsHits(
  c: CompanyScopeCtx,
  sb: ReturnType<typeof getSupabaseService>,
  w: string,
  hits: Hit[],
  degraded: HitType[],
): Promise<void> {
  if (!openableTypes(callerOf(c)).has("ds_number")) return;
  if (!/ds/i.test(w)) return;
  const [res] = await Promise.allSettled([scopeToCompany(
    sb.from("dead_stock_tags").select("id, ds_no, item_code, product_name, status, created_at").ilike("ds_no", w), c,
  ).order("ds_no").limit(PER_SOURCE_LIMIT)]);
  for (const r of sourceRows(res!, "ds_number", degraded)) {
    const no = str(r.ds_no);
    if (!no) continue;
    hits.push({
      type: "ds_number", id: str(r.id) ?? no, title: no,
      subtitle: [str(r.item_code), str(r.product_name)].filter(Boolean).join(" - ") || null,
      date: str(r.created_at)?.slice(0, 10) ?? null, status: str(r.status),
      link: `/scm/ds/${encodeURIComponent(no)}`,
    });
  }
}

async function appendConsignmentHits(
  c: CompanyScopeCtx,
  sb: ReturnType<typeof getSupabaseService>,
  w: string,
  hits: Hit[],
  degraded: HitType[],
  own: OwnRows,
): Promise<void> {
  const can = openableTypes(callerOf(c));
  const sources = CONSIGNMENT_SOURCES.filter((s) => can.has(s.type));
  if (sources.length === 0) return;
  const results = await Promise.allSettled(sources.map(async (s) => {
    const q = scopeToCompany(sb.from(s.table).select(s.cols).ilike(s.docNo, w), c);
    const rows = s.type === "consignment_order" ? (await own("consignment_order"))(q) : q;
    return await rows.order(s.date, { ascending: false }).limit(PER_SOURCE_LIMIT);
  }));
  sources.forEach((s, i) => {
    for (const r of sourceRows(results[i]!, s.type, degraded)) {
      const no = str(r[s.docNo]);
      const link = s.link(r);
      if (!no || !link) continue;
      hits.push({
        type: s.type,
        id: str(r.id) ?? no,
        title: no,
        subtitle: s.party(r),
        date: str(r[s.date]),
        status: str(r.status),
        link,
      });
    }
  });
}

function sourceRows(
  res: PromiseSettledResult<{ data: unknown; error: unknown }>,
  type: HitType,
  degraded: HitType[],
): Array<Record<string, unknown>> {
  if (res.status === "rejected") {
    console.warn(`[search] source ${type} rejected:`, res.reason);
    if (!degraded.includes(type)) degraded.push(type);
    return [];
  }
  if (res.value.error) {
    console.warn(`[search] source ${type} errored:`, res.value.error);
    if (!degraded.includes(type)) degraded.push(type);
    return [];
  }
  return (res.value.data ?? []) as Array<Record<string, unknown>>;
}

function embedField(v: unknown, field: string): string | null {
  if (v == null) return null;
  const row = Array.isArray(v) ? v[0] : v;
  if (row == null || typeof row !== "object") return null;
  return str((row as Record<string, unknown>)[field]);
}

function pick<T extends Record<string, unknown>>(row: T, snake: string): string | null {
  const camel = snake.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase());
  const v = (row as Record<string, unknown>)[camel] ?? (row as Record<string, unknown>)[snake];
  return v == null ? null : String(v);
}

function str(v: unknown): string | null {
  return v == null ? null : String(v);
}

export default app;
