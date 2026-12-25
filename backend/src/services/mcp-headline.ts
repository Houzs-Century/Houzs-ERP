type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

const THINGS: Record<string, string> = {
  accounting: "accounting entry", "acc-events": "accounting task", addons: "add-on", assr: "service case", "ap-invoices": "supplier bill", announcements: "announcement",
  attendance: "attendance record", branding: "company branding", categories: "category", "consignment-notes": "consignment note", "consignment-returns": "consignment return",
  "consignment-sales-orders": "consignment order", "consignment-receives": "consignment receive", "credit-notes": "credit note", currencies: "currency", "dead-stock": "dead stock item",
  "delivery-orders-mfg": "delivery order", "delivery-planning": "delivery plan", "delivery-returns": "delivery return", "delivery-rates": "delivery rate", departments: "department", "deposit-invoices": "deposit invoice",
  "dp-orders": "delivery planning job", drivers: "driver", "driver-leave": "driver leave", "fabric-tracking": "fabric", "fabric-tier-addon": "fabric tier price", "fleet-maintenance": "lorry record", "pos-admin": "POS setup", "it-support": "IT ticket", support: "IT ticket",
  grns: "goods receipt", helpers: "helper", hr: "HR record", inventory: "stock", lorries: "lorry", "mail-center": "mailbox", meetings: "meeting", memos: "memo",
  "mfg-products": "product", "mfg-purchase-orders": "purchase order", "mfg-sales-orders": "sales order", mrp: "material plan", "mrp-lead-times": "lead time", "mrp-supplier-lead-times": "supplier lead time",
  "payment-requests": "payment request", "payment-vouchers": "payment voucher", "po-amendments": "purchase order change request", "so-amendments": "sales order change request",
  pos: "POS item", positions: "position", "product-models": "product model", projects: "project", "purchase-consignment-orders": "purchase consignment order",
  "purchase-invoices": "purchase invoice", "purchase-returns": "purchase return", quotes: "quotation", receipts: "receipt", roles: "role", sales: "sales entry",
  "sales-invoices": "sales invoice", "stock-takes": "stock take", "stock-transfers": "stock transfer", suppliers: "supplier", "table-layouts": "table layout",
  trips: "trip", users: "staff account", venues: "venue", warehouse: "warehouse", "warehouse-racks": "rack", "idea-box": "idea", "sofa-combos": "sofa combo",
  "sofa-quick-picks": "sofa quick pick", "scan-po": "scanned purchase order", "staff-advances": "staff advance", "service-reminders": "service reminder",
  "threepl-rates": "transport company rate", "work-orders": "work order",
};

const AREAS: Record<string, string> = {
  accounting: "Accounting", "acc-events": "Event accounting", attendance: "Attendance", hr: "HR", inventory: "Stock", "it-support": "IT support", "mail-center": "Mail",
  meetings: "Meetings", mrp: "Material planning", pos: "POS", "pos-admin": "POS setup", projects: "Projects", warehouse: "Warehouse",
};

const VERBS: Record<string, string> = {
  end: "End",
  ack: "Acknowledge", approve: "Approve", archive: "Archive", cancel: "Cancel", check: "Check", close: "Close", complete: "Complete", confirm: "Confirm", copy: "Copy",
  duplicate: "Copy", escalate: "Escalate", invite: "Invite", lock: "Lock", merge: "Merge", pay: "Record a payment for", post: "Post", publish: "Publish", reject: "Reject",
  "reset-password": "Send a password reset link to", restore: "Restore", resend: "Send again", reopen: "Reopen", remind: "Send a reminder for", revert: "Undo",
  review: "Review", reverse: "Reverse", send: "Send", submit: "Submit", transition: "Move to another stage", unarchive: "Restore", unlock: "Unlock", void: "Void",
  withdraw: "Withdraw", "generate-po": "Make the purchase order for", "approve-refund": "Approve the refund on",
};

const words = (p: string): string => p.replace(/[-_]/g, " ");
const singular = (t: string): string => t.replace(/ies$/, "y").replace(/([^s])s$/, "$1");
const sentence = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
const article = (t: string): string => `${/^[aeiou]/i.test(t) ? "an" : "a"} ${t}`;

/** What a catalogued route does, to what: "Cancel sales order SO-1 (Tan)", "Add a payment to sales order SO-1". */
export function actionPhrase(method: string, routePath: string, record: string): string {
  const parts = routePath.replace(/\?.*$/, "").split("/").filter((p) => p && !/^(api|scm)$/.test(p));
  let name = parts[0] ?? "record";
  let rest = parts.slice(1);
  let before = "";
  const typed = { so: "mfg-sales-orders", do: "delivery-orders-mfg", assr: "assr", dp: "dp-orders" } as Record<string, string>;
  if (name === "delivery-planning" && typed[rest[0]]) {
    before = "Delivery planning: ";
    name = typed[rest[0]];
    rest = rest.slice(1);
  }
  const thing = THINGS[name] ?? singular(words(name));
  const onRecord = rest.findIndex((p) => p.startsWith(":"));
  const afterId = onRecord >= 0 ? rest.slice(onRecord + 1) : rest;
  const subs = afterId.filter((p) => !p.startsWith(":"));
  const last = afterId.at(-1) ?? "";
  const subId = last.startsWith(":");
  const about = subs.map(words).join(" ").replace(/\bkpi\b/g, "KPI");
  const named = [thing, record].filter(Boolean).join(" ");
  const say = (t: string): string => sentence(`${before}${t}`.trim().replace(/\s+/g, " "));

  const tail = subs.at(-1) ?? "";
  if (tail === "status") return say(`change the status of ${subs.length > 1 ? `${words(subs.slice(0, -1).join(" "))} on ` : ""}${named}`);
  if (VERBS[tail] && !subId) {
    const what = subs.slice(0, -1).map(words).join(" ").replace(/\bkpi\b/g, "KPI");
    return say(`${VERBS[tail]} ${what ? `${what} on ` : ""}${named}`);
  }
  if (!subs.length) {
    if (method === "DELETE") return say(`remove ${named}`);
    if (method === "POST" && onRecord < 0) return say(`new ${named}`);
    return say(`change ${named}`);
  }
  if (onRecord < 0) {
    const area = AREAS[name] ?? sentence(thing);
    if (method === "DELETE") return say(`remove ${about} (${area}) ${record}`);
    if (method === "POST") return say(`${area}: ${about} ${record}`);
    return say(`change ${about} (${area}) ${record}`);
  }
  const one = subs.length === 1 && /s$/.test(subs[0]) ? singular(about) : "";
  if (method === "POST" && one) return say(`add ${article(one)} to ${named}`);
  if (method === "POST") return say(`${about} for ${named}`);
  const does = method === "DELETE" ? "remove" : "change";
  if (one && subId) return say(`${does} ${article(one)} ${method === "DELETE" ? "from" : "on"} ${named}`);
  return say(`${does} ${about} ${method === "DELETE" ? "from" : "on"} ${named}`);
}

const NUMBERS = ["do_number", "grn_number", "po_number", "invoice_number", "pv_number", "return_number", "transfer_no", "take_no", "adjustment_no", "amendment_no", "note_no", "assr_no", "penaltyNo", "ref_no", "number", "doc_no", "case_no", "sku", "code", "item_code", "plate", "staff_code"];
const NAMES = ["debtor_name", "customer_name", "supplier_name", "payee_name", "full_name", "display_name", "name", "title"];

const camel = (k: string): string => k.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());

function firstOf(docs: readonly unknown[], keys: readonly string[]): string {
  const layers = docs.flatMap((d) => {
    const top = obj(d);
    return [top, ...Object.values(top).map(obj)];
  });
  for (const layer of layers) {
    for (const k of keys) {
      for (const n of [k, camel(k)]) {
        const v = layer[n];
        if (typeof v === "string" && v.trim()) return v.trim().replace(/\s+/g, " ").slice(0, 80);
      }
    }
  }
  return "";
}

/** The record by its number and name; an id only when it has neither. */
export function recordLabel(before: unknown, body: Obj, params: Record<string, string>, namedBy: readonly string[] = []): string {
  const docs = [before, body];
  const number = firstOf([before], namedBy.length ? namedBy : NUMBERS) || firstOf([before], NUMBERS);
  const name = firstOf(docs, NAMES);
  if (number) return name && name !== number ? `${number} (${name})` : number;
  const param = Object.values(params).at(-1) ?? "";
  const readable = /[A-Za-z]/.test(param) && /\d/.test(param) && param.includes("-") && !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(param) && !param.includes("{");
  if (name) return `"${name}"`;
  if (!param || param.includes("{")) return "";
  if (readable) return param;
  if (/^[a-z_.-]+$/i.test(param)) return `(${words(param).replace(/\./g, " ")})`;
  return `ID ending ${param.slice(-6)}`;
}
