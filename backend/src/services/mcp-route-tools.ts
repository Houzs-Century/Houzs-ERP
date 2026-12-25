import { WRITE_METHODS } from "../middleware/idempotency";
import { pickDocumentHit, type DocRead } from "./mcp-get-document";
import { parseFetchId } from "./mcp-quick";
import { caseIdFrom, caseIdFromList } from "./mcp-write-actions";
import { fieldValue, proposeRouteChange, type RouteOut, type RouteWriteDeps, type RouteWriteRequest } from "./mcp-route-writes";
import { matchRoute } from "./mcp-route-catalog";
import type { ModuleSwitches } from "./mcp-store";
import { APPROVAL_SOURCES, pendingApprovals, proposeDecision } from "./mcp-approvals";
import { proposeReschedule, RESCHEDULE_TOOL, rescheduleTool } from "./mcp-reschedule";
import { BULK_MAX, BULK_TOOL, JOB_MAX, JOB_TOOL, proposeBulkChange, proposeJob } from "./mcp-bulk";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const enc = encodeURIComponent;

const proposeHint = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const COMPANY = { type: "string", enum: ["HOUZS", "2990"], description: "Which company's record (default HOUZS). 2990 is company 2: a Houzs record cannot be changed from 2990 and back." };
const RULE = "Nothing is written yet: it returns a summary of every field before -> after and a confirmationId. Show the summary to the person. Only call confirm_action after they explicitly say yes. A high-risk change is then finished only by the person's Approve click on the approval list in the ERP. Taking something away (a delete, or a row off a list) is always high-risk and always lists what goes before it happens.";
const FIELDS = { type: "object", additionalProperties: true };

const KINDS = { type: "string", enum: APPROVAL_SOURCES.map((x) => x.kind), description: "kind from pending_approvals" };

/** Approvals through the connector (audit 2026-12-15, like Hookka's): list what waits for the person, then approve / reject one. */
export const APPROVAL_TOOLS = [
  {
    name: "pending_approvals",
    title: "Waiting for my approval",
    description: `What waits for THIS person's decision in the ERP, in one call, read with their own permissions, for these kinds: payment vouchers to check and to approve, SO and PO cancel requests, SO and PO amendments, announcements, HR penalties, sales change requests, backdated payments and mail address requests. Other approvals (leave, claims, overtime) are not in it. It reads ONE company: ask again with the other company before saying nothing waits anywhere. Each item has kind + id for approve / reject. If complete is false, say which lists are in incomplete: never tell the person nothing else is waiting.`,
    inputSchema: { type: "object", properties: { company: COMPANY }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "approve",
    title: "Propose approving one waiting item",
    description: `Approve one item from pending_approvals (kind + id; reason is an optional note). An amendment approval lists every line it adds, changes or removes. ${RULE}`,
    inputSchema: { type: "object", properties: { kind: KINDS, id: { type: "string" }, reason: { type: "string" }, company: COMPANY }, required: ["kind", "id"], additionalProperties: false },
    annotations: proposeHint,
  },
  {
    name: "reject",
    title: "Propose rejecting one waiting item",
    description: `Reject one item from pending_approvals (kind + id + reason; the reason is required for cancel requests, amendments, announcements and penalties). Rejecting never deletes the record. ${RULE}`,
    inputSchema: { type: "object", properties: { kind: KINDS, id: { type: "string" }, reason: { type: "string" }, company: COMPANY }, required: ["kind", "id"], additionalProperties: false },
    annotations: proposeHint,
  },
];
/** The generic write tool and the named wrappers (owner 2026-12-13). Each one ends in proposeRouteChange. */
export const ROUTE_TOOLS = [
  {
    name: "propose_change",
    title: "Propose any ERP change (the person confirms)",
    description: `Prepare one ERP write exactly as the ERP page would send it: method, the API path with real ids, and body (only the fields that route reads). It runs as the signed-in person, with their permissions, only after they confirm, and is logged under their name. DELETE is offered only on the actions the owner opened by name, and only when the row can be read first and shown: pass parent (and find, if the page needs a date or period) so the AI can find it. To take a row off a list inside an edit, send removes_rows: true. ${RULE} Prefer the named propose_* tools when one fits.`,
    inputSchema: {
      type: "object",
      properties: {
        method: { type: "string", enum: [...WRITE_METHODS] },
        path: { type: "string", description: "e.g. /api/scm/mfg-sales-orders/HC-SO-2612-001" },
        body: FIELDS,
        removes_rows: { type: "boolean", description: "The person asked for something to be taken off a list in this edit. Without it, an edit that would drop a row is refused." },
        parent: { type: "string", description: "For a DELETE whose row lives on a document or person: that record's id or number, so the AI can read the row and show it." },
        find: { type: "string", description: "For a DELETE whose page needs filters to show the row, e.g. period=2026-12 or date=2026-12-01." },
        company: COMPANY,
      },
      required: ["method", "path"],
      additionalProperties: false,
    },
    annotations: proposeHint,
  },
  {
    name: BULK_TOOL,
    title: "Propose one change to many records (the person approves)",
    description: `Prepare the same kind of change on up to ${BULK_MAX} EXISTING records at once. changes is a list of {method, path, body}: each row exactly as propose_change would take it, one row per record, no creates. Every row is checked like propose_change. The whole proposal is always high-risk: after the person's yes it waits for their own Approve on the ERP approval list, which shows every row before -> after. Each row then runs on its own: a record that changed since is skipped, the rest still run, and every row is logged. ${RULE}`,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short name for the whole change, e.g. Move 12 sales orders to 5 Jan" },
        changes: { type: "array", maxItems: BULK_MAX, items: { type: "object", properties: { method: { type: "string", enum: WRITE_METHODS.filter((m) => m !== "DELETE") }, path: { type: "string" }, body: { type: "object", additionalProperties: true }, company: COMPANY }, required: ["method", "path", "body"], additionalProperties: false } },
        company: COMPANY,
      },
      required: ["changes"],
      additionalProperties: false,
    },
    annotations: proposeHint,
  },
  {
    name: JOB_TOOL,
    title: "Propose one piece of work in several steps (the person approves once)",
    description: `One card for the 2 to ${JOB_MAX} steps of ONE piece of work, so the person reads them together and approves ONCE instead of once per step. Example: a customer complaint = open the service case (with the technician in assigned_to), move the delivery date, reply to the customer. steps is a list of {method, path, body}, each exactly as propose_change would take it, in the order they should happen; a step may open a new record. A LATER STEP MAY HANG ON A RECORD AN EARLIER STEP OPENS: write that step's number in place of the id, as a whole path segment, e.g. step 1 is POST /api/assr and step 2 is POST /api/assr/{step1}/notes. The record has no number until the person approves, so never invent one and never ask the person for one; the ERP's own number goes in at Approve, the record is then read as the person before the step writes, and the card tells the person the step hangs on what step 1 opens. A step may hang on one earlier step only. One step per record: put all of a record's fields in one step. Taking something away is never a step: propose it on its own. A job card is ALWAYS high-risk, whatever its steps are, so it is finished only by the person's own Approve click on the ERP approval list. THE STEPS ARE NOT ALL-OR-NOTHING: they run one after another, and if one fails the steps before it stay done and are not rolled back, the job STOPS there, and the steps after it are not attempted. Putting a step back differs per step: a step that only changes fields can usually be undone for 7 days, but a step that OPENS a record, SENDS something out, changes lines or is reviewed by the ERP can NEVER be put back through the AI, and the card marks each of those with its reason. Tell the person all of that in those words. ${RULE}`,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short name for the whole piece of work, e.g. Complaint from Mrs Tan on HC-SO-2612-014" },
        steps: {
          type: "array",
          minItems: 2,
          maxItems: JOB_MAX,
          items: { type: "object", properties: { method: { type: "string", enum: WRITE_METHODS.filter((m) => m !== "DELETE") }, path: { type: "string" }, body: { type: "object", additionalProperties: true }, company: COMPANY }, required: ["method", "path", "body"], additionalProperties: false },
        },
        company: COMPANY,
      },
      required: ["steps"],
      additionalProperties: false,
    },
    annotations: proposeHint,
  },
  {
    name: "propose_so_update",
    title: "Propose a sales order date / header change",
    description: `Change a sales order's dates or header (customerDeliveryDate, processingDate, amendedDeliveryDate + amendReason, amendDateFromCustomer, targetDate, soDate, address, phone, note, remarks ...), the same as Save on the SO page. ${RULE}`,
    inputSchema: { type: "object", properties: { number: { type: "string", description: "SO number, e.g. HC-SO-2612-001" }, fields: FIELDS, company: COMPANY }, required: ["number", "fields"], additionalProperties: false },
    annotations: proposeHint,
  },
  {
    name: "propose_production_date",
    title: "Propose a production (processing) date change",
    description: `Houzs has no production orders: the date an order goes into production is the sales order's Processing Date. This changes it (and optionally the customer delivery date). ${RULE}`,
    inputSchema: { type: "object", properties: { number: { type: "string", description: "SO number" }, processing_date: { type: "string", description: "YYYY-MM-DD, or empty to clear" }, delivery_date: { type: "string", description: "Optional new customer delivery date YYYY-MM-DD" }, company: COMPANY }, required: ["number", "processing_date"], additionalProperties: false },
    annotations: proposeHint,
  },
  {
    name: "propose_customer_price",
    title: "Propose a product selling price change",
    description: `Change a product's customer selling price (Sell price, Price 1 or PWP price, in RM) on the SKU Master, the same as Save on the product page. Cost and structure are not changed here. ${RULE}`,
    inputSchema: { type: "object", properties: { code: { type: "string", description: "Product (SKU) code" }, sell_price_rm: { type: "number" }, price1_rm: { type: "number" }, pwp_price_rm: { type: "number" }, notes: { type: "string", description: "Reason, kept in the price history" }, company: COMPANY }, required: ["code"], additionalProperties: false },
    annotations: proposeHint,
  },
  {
    name: "propose_service_case_update",
    title: "Propose a service case field change",
    description: `Change fields on an after-sales service case (e.g. service_category, issue_category, priority, item_code, complaint_issue, action_remark, deadline_at, assigned_to), the same as Save on the case page. ${RULE}`,
    inputSchema: { type: "object", properties: { id: { type: "string", description: "Case number or assr_case:<id>" }, fields: FIELDS, company: COMPANY }, required: ["id", "fields"], additionalProperties: false },
    annotations: proposeHint,
  },
  {
    name: "propose_delivery_planning",
    title: "Propose a delivery planning board change",
    description: `Change a row on the Delivery Planning board: part "fields" (amendedDeliveryDate, amendReason, timeRange, deliverySubstatus, deliveryMessageStatus, dpRemark ...) or part "schedule" (scheduleDate, tripId, lorryId, driverId, helper1Id, helper2Id, stopNo). One part per proposal. ${RULE}`,
    inputSchema: { type: "object", properties: { type: { type: "string", enum: ["so", "do", "assr"] }, number: { type: "string", description: "SO / DO number or service case number" }, part: { type: "string", enum: ["fields", "schedule"] }, fields: FIELDS, company: COMPANY }, required: ["type", "number", "part", "fields"], additionalProperties: false },
    annotations: proposeHint,
  },
  rescheduleTool(RULE, COMPANY, proposeHint),
  {
    name: "propose_do_confirm",
    title: "Propose confirming a delivery order",
    description: `Confirm a draft delivery order (status LOADED: stock leaves, the customer email goes out), the same as Confirm on the DO page. ${RULE}`,
    inputSchema: { type: "object", properties: { number: { type: "string", description: "DO number" }, company: COMPANY }, required: ["number"], additionalProperties: false },
    annotations: proposeHint,
  },
  {
    name: "propose_po_supplier_date",
    title: "Propose a purchase order supplier date",
    description: `Record the supplier's delivery date on a purchase order in the next empty Supplier Date slot (2, 3, 4; a recorded date is history and is never overwritten), the same as the PO page. ${RULE}`,
    inputSchema: { type: "object", properties: { number: { type: "string", description: "PO number" }, date: { type: "string", description: "YYYY-MM-DD" }, company: COMPANY }, required: ["number", "date"], additionalProperties: false },
    annotations: proposeHint,
  },
  ...APPROVAL_TOOLS,
] as const;


export const ROUTE_TOOL_NAMES = new Set<string>(ROUTE_TOOLS.map((t) => t.name));
export const isRouteTool = (name: string): boolean => ROUTE_TOOL_NAMES.has(name);

const WRAPPER_MODULE: Record<string, string> = {
  propose_so_update: "sales-orders",
  propose_production_date: "sales-orders",
  propose_customer_price: "products",
  propose_service_case_update: "service-cases",
  propose_delivery_planning: "delivery",
  [RESCHEDULE_TOOL]: "delivery",
  propose_do_confirm: "delivery",
  propose_po_supplier_date: "purchasing",
};

/** Listed only while the master switch is on and the tool's module (any module for propose_change) is switched on. */
export function routeToolVisible(name: string, master: boolean, mods: ModuleSwitches): boolean {
  if (!isRouteTool(name)) return true;
  if (!master) return false;
  if (name === "propose_change" || name === BULK_TOOL || name === JOB_TOOL || APPROVAL_TOOLS.some((t) => t.name === name)) return Object.values(mods).some((m) => m.on);
  const m = WRAPPER_MODULE[name];
  return Object.prototype.hasOwnProperty.call(mods, m) && mods[m].on;
}

const refuse = (text: string, status: number, target: string): RouteOut => ({ text, isError: true, status, note: text.slice(0, 120), target });

async function docId(read: RouteWriteDeps["read"], number: string, type: string, company: string | null): Promise<{ ok: true; id: string } | { ok: false; out: RouteOut }> {
  const direct = parseFetchId(number);
  if (direct && direct.kind === type) return { ok: true, id: direct.rowId };
  const found = await read(`/api/search?q=${enc(number)}`, company);
  if (!found.ok) return { ok: false, out: refuse(found.message, found.status, `find ${number}`) };
  const { hit, candidates } = pickDocumentHit(found.value, number);
  if (!hit || hit.type !== type) return { ok: false, out: refuse(candidates.length ? `No ${type.replace(/_/g, " ")} is numbered exactly "${number}" that you can open. Close matches: ${candidates.join("; ")}.` : `No ${type.replace(/_/g, " ")} numbered "${number}" that you can open in this company.`, 404, `find ${number}`) };
  return { ok: true, id: hit.id };
}

async function readOrRefuse(read: RouteWriteDeps["read"], path: string, company: string | null, what: string): Promise<{ ok: true; value: unknown } | { ok: false; out: RouteOut }> {
  const r: DocRead = await read(path, company);
  if (r.ok) return { ok: true, value: r.value };
  return { ok: false, out: refuse(r.status === 404 ? `${what} is not in this company or not in your scope.` : r.status === 401 || r.status === 403 ? `You may not open ${what} in the ERP.` : r.message, r.status, `read ${what}`) };
}

const toSen = (rm: unknown): number | null => (typeof rm === "number" && Number.isFinite(rm) && rm >= 0 ? Math.round(rm * 100) : null);

/** A named wrapper -> the one route call it stands for. */
export async function wrapperRequest(deps: RouteWriteDeps, name: string, args: Obj, company: string | null): Promise<{ ok: true; req: RouteWriteRequest } | { ok: false; out: RouteOut }> {
  const base = { company, beforePath: null, title: null };
  if (name === "propose_change") {
    return { ok: true, req: { ...base, method: str(args.method), path: str(args.path), body: args.body ?? {}, removesRows: args.removes_rows === true, parent: str(args.parent), find: str(args.find) } };
  }
  if (name === "propose_so_update" || name === "propose_production_date") {
    const number = str(args.number);
    if (!number) return { ok: false, out: refuse("Give the SO number.", 400, name) };
    const fields: Obj = name === "propose_so_update" ? { ...obj(args.fields) } : { processingDate: str(args.processing_date) || null, ...(str(args.delivery_date) ? { customerDeliveryDate: str(args.delivery_date) } : {}) };
    delete fields.version;
    const path = `/api/scm/mfg-sales-orders/${enc(number)}`;
    const so = await readOrRefuse(deps.read, path, company, `sales order ${number}`);
    if (!so.ok) return so;
    const version = fieldValue(so.value, "version");
    return { ok: true, req: { ...base, method: "PATCH", path, body: { ...fields, ...(typeof version === "number" ? { version } : {}) }, title: `Change sales order ${number}`, routeWords: true } };
  }
  if (name === "propose_customer_price") {
    const code = str(args.code);
    if (!code) return { ok: false, out: refuse("Give the product (SKU) code.", 400, name) };
    const list = await readOrRefuse(deps.read, `/api/scm/mfg-products?search=${enc(code)}`, company, `product ${code}`);
    if (!list.ok) return list;
    const p = (Array.isArray(obj(list.value).products) ? (obj(list.value).products as unknown[]) : []).map(obj).find((x) => str(x.code).toLowerCase() === code.toLowerCase());
    if (!p || !str(p.id)) return { ok: false, out: refuse(`No product with code ${code} in this company.`, 404, name) };
    const body: Obj = {};
    for (const [arg, key] of [["sell_price_rm", "sellPriceSen"], ["price1_rm", "price1Sen"], ["pwp_price_rm", "pwpPriceSen"]] as const) {
      if (args[arg] === undefined) continue;
      const sen = toSen(args[arg]);
      if (sen === null) return { ok: false, out: refuse(`${arg} must be a number of RM, 0 or more.`, 400, name) };
      body[key] = sen;
    }
    if (!Object.keys(body).length) return { ok: false, out: refuse("Give sell_price_rm, price1_rm or pwp_price_rm.", 400, name) };
    if (str(args.notes)) body.notes = str(args.notes);
    return { ok: true, req: { ...base, method: "PATCH", path: `/api/scm/mfg-products/${enc(str(p.id))}`, body, title: `Change the selling price of ${code} (amounts in sen: RM x 100)`, routeWords: true } };
  }
  if (name === "propose_service_case_update") {
    const ref = caseIdFrom(args.id);
    if (!ref) return { ok: false, out: refuse("Give the service case number or its id from search.", 400, name) };
    let id = "id" in ref ? ref.id : "";
    if ("number" in ref) {
      const found = await readOrRefuse(deps.read, `/api/assr?search=${enc(ref.number)}&per_page=10`, company, `service case ${ref.number}`);
      if (!found.ok) return found;
      id = caseIdFromList(found.value, ref.number) ?? "";
      if (!id) return { ok: false, out: refuse(`No service case numbered ${ref.number} that you may see.`, 404, name) };
    }
    return { ok: true, req: { ...base, method: "PATCH", path: `/api/assr/${id}`, body: obj(args.fields), title: `Change service case ${str(args.id)}`, routeWords: true } };
  }
  if (name === "propose_delivery_planning") {
    const type = str(args.type);
    const part = str(args.part);
    const number = str(args.number);
    if (!["so", "do", "assr"].includes(type) || !["fields", "schedule"].includes(part) || !number) return { ok: false, out: refuse("Give type (so, do or assr), number and part (fields or schedule).", 400, name) };
    let id = number;
    let beforePath = `/api/scm/mfg-sales-orders/${enc(number)}`;
    if (type === "do") {
      const d = await docId(deps.read, number, "delivery_order", company);
      if (!d.ok) return d;
      id = d.id;
      beforePath = `/api/scm/delivery-orders-mfg/${enc(id)}`;
    } else if (type === "assr") {
      const ref = caseIdFrom(number);
      if (!ref) return { ok: false, out: refuse("Give the service case number.", 400, name) };
      id = "id" in ref ? ref.id : "";
      if ("number" in ref) {
        const found = await readOrRefuse(deps.read, `/api/assr?search=${enc(ref.number)}&per_page=10`, company, `service case ${ref.number}`);
        if (!found.ok) return found;
        id = caseIdFromList(found.value, ref.number) ?? "";
      }
      if (!id) return { ok: false, out: refuse(`No service case numbered ${number} that you may see.`, 404, name) };
      beforePath = `/api/assr/${id}`;
    }
    return { ok: true, req: { ...base, method: "PATCH", path: `/api/scm/delivery-planning/${type}/${enc(id)}/${part}`, body: obj(args.fields), beforePath, title: `Delivery planning: ${part} of ${type.toUpperCase()} ${number}`, routeWords: true } };
  }
  if (name === "propose_do_confirm") {
    const d = await docId(deps.read, str(args.number), "delivery_order", company);
    if (!d.ok) return d;
    return { ok: true, req: { ...base, method: "PATCH", path: `/api/scm/delivery-orders-mfg/${enc(d.id)}/status`, body: { status: "LOADED" }, title: `Confirm delivery order ${str(args.number)} (status LOADED)`, routeWords: true } };
  }
  if (name === "propose_po_supplier_date") {
    const date = str(args.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, out: refuse("date is YYYY-MM-DD.", 400, name) };
    const d = await docId(deps.read, str(args.number), "purchase_order", company);
    if (!d.ok) return d;
    const path = `/api/scm/mfg-purchase-orders/${enc(d.id)}`;
    const po = await readOrRefuse(deps.read, path, company, `purchase order ${str(args.number)}`);
    if (!po.ok) return po;
    const slot = [2, 3, 4].find((n) => !str(fieldValue(po.value, `supplier_delivery_date_${n}`)));
    if (!slot) return { ok: false, out: refuse("Supplier Dates 2, 3 and 4 are all recorded on this PO; a recorded date is history. Change it on the PO page if it is wrong.", 409, name) };
    const updatedAt = str(fieldValue(po.value, "updated_at"));
    return { ok: true, req: { ...base, method: "PATCH", path, body: { [`supplierDeliveryDate${slot}`]: date, ...(updatedAt ? { expectedUpdatedAt: updatedAt } : {}) }, title: `Purchase order ${str(args.number)}: Supplier Date ${slot}`, routeWords: true } };
  }
  return { ok: false, out: refuse(`Unknown tool: ${name}`, 400, name) };
}

/** Run a route tool: the wrapper builds the call, then the one propose pipeline. */
export async function runRouteTool(deps: RouteWriteDeps, name: string, args: Obj, company: string | null): Promise<RouteOut> {
  if (name === "pending_approvals") {
    const got = await pendingApprovals(deps, company);
    return { text: JSON.stringify({ company: company ?? "the current company only", count: got.items.length, complete: got.incomplete.length === 0, ...(got.incomplete.length ? { incomplete: got.incomplete } : {}), ...(got.notOpen.length ? { notOpenToThisPerson: got.notOpen } : {}), items: got.items, next: "approve or reject {kind, id} prepares one decision; nothing is done until the person confirms (high-risk ones then wait for their Approve in the ERP)." }), isError: false, status: 200, note: "", target: "pending_approvals" };
  }
  if (name === "approve" || name === "reject") return proposeDecision(deps, name, args, company);
  if (name === BULK_TOOL) return proposeBulkChange(deps, args, company, proposeRouteChange);
  if (name === RESCHEDULE_TOOL) return proposeReschedule(deps, args, company, proposeRouteChange);
  if (name === JOB_TOOL) return proposeJob(deps, args, company, proposeRouteChange);
  const w = await wrapperRequest(deps, name, args, company);
  if (!w.ok) return w.out;
  if (name !== "propose_change" && !matchRoute(w.req.method, w.req.path)) return refuse("That record cannot be changed through the AI.", 400, name);
  return proposeRouteChange(deps, w.req);
}
