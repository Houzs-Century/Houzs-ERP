/* What each phone menu and Profile row asks the server for when it opens, with
 * the screen's own default filters, and the main create forms. checkScreens signs
 * in as the reviewer against a RUNNING app and reports every call that does not
 * answer 200 with something to show. It WRITES (four creates, one approve, one
 * reject), so it is only for a throwaway database: see rehearse.mjs.
 */
import { PICTURES } from "./pictures.mjs";
import { addDays, mytToday } from "./seed.mjs";

const list = (url, rows, one) => ({ url, rows, one });
const count = (key) => (body) => (key ? body?.[key] : body)?.length ?? 0;
const byId = (path) => (row) => `${path}/${encodeURIComponent(row.id)}`;
const byDoc = (path) => (row) => `${path}/${encodeURIComponent(row.doc_no)}`;
const month = (d) => `${d.today.slice(0, 7)}-01`;
const monthEnd = (d) => new Date(Date.UTC(Number(d.today.slice(0, 4)), Number(d.today.slice(5, 7)), 0)).toISOString().slice(0, 10);

/** path of a menu row -> the calls its screen makes first. */
export const SCREENS = {
  "/hr/punch": [
    list("/api/attendance/me", count("recent")),
    list("/api/attendance/me/pay", (b) => (b?.estimate?.netSen > 0 && b.estimate.absentDays === 0 ? b.estimate.daysWorked : 0)),
    list("/api/attendance/leave", count("mine")),
  ],
  "/scm/sales-orders": [list("/api/scm/mfg-sales-orders?page=0&pageSize=30&sort=so_date%3Adesc&lines=0", count("salesOrders"), byDoc("/api/scm/mfg-sales-orders"))],
  "/scm/amendments": [list("/api/scm/so-amendments", count("amendments"), byId("/api/scm/so-amendments"))],
  "/scm/sales-orders/maintenance": [
    list("/api/scm/so-dropdown-options?includeInactive=1", (b) => Object.values(b?.options ?? {}).flat().length),
    list("/api/scm/localities", count("localities")),
    list("/api/scm/mfg-products/categories", count("categories")),
    list("/api/scm/delivery-fees", (b) => (b?.sofaLeadDays ? 1 : 0)),
  ],
  "/scm/delivery-orders": [list("/api/scm/delivery-orders-mfg?page=0&pageSize=30", count("deliveryOrders"), byId("/api/scm/delivery-orders-mfg"))],
  "/scm/sales-invoices": [list("/api/scm/sales-invoices?page=0&pageSize=30", count("salesInvoices"), byId("/api/scm/sales-invoices"))],
  "/scm/delivery-returns": [list("/api/scm/delivery-returns?limit=500", count("deliveryReturns"), byId("/api/scm/delivery-returns"))],
  "/scm/accounting": [list("/api/scm/accounting/accounts", count("accounts"))],
  "/reports/fair-report": [list("/api/scm/reports/fair-report?stage=so", (b) => (b?.rows ?? []).filter((r) => r.selling_sen > 0).length)],
  "/scm/payment-requests": [list("/api/scm/payment-requests", count("requests"), byId("/api/scm/payment-requests"))],
  "/scm/product-requests": [list("/api/scm/product-requests", count("requests"), byId("/api/scm/product-requests"))],
  "/projects": [
    list("/api/projects?page=1&per_page=30", count("data"), byId("/api/projects")),
    list("/api/projects/brands", count("data")),
    list("/api/projects/venues", count("data")),
    list("/api/projects/event-types", count("data")),
  ],
  "/projects?view=defects": [list("/api/projects/defect-list", count("rows"), (row) => `/api/projects/attachments/${row.r2_key}`)],
  "/assr": [list("/api/assr?page=1&per_page=30&sort_by=assr_no&sort_dir=desc", count("data"), byId("/api/assr"))],
  "/scm/procurement-overview": [list((d) => `/api/scm/procurement-overview?from=${month(d)}&to=${d.today}&dueTo=${monthEnd(d)}&basis=original&scope=all`, count("lines"))],
  "/scm/mrp": [list("/api/scm/mrp?includeUndated=false", (b) => (b?.skus?.length ?? 0) + (b?.sofaSets?.length ?? 0))],
  "/scm/purchase-orders": [list("/api/scm/mfg-purchase-orders?page=0&pageSize=30", count("purchaseOrders"), byId("/api/scm/mfg-purchase-orders"))],
  "/scm/po-amendments": [list("/api/scm/po-amendments", count("amendments"), byId("/api/scm/po-amendments"))],
  "/scm/grns": [list("/api/scm/grns?page=0&pageSize=30", count("grns"), byId("/api/scm/grns"))],
  "/scm/purchase-invoices": [list("/api/scm/purchase-invoices?page=0&pageSize=30", count("purchaseInvoices"), byId("/api/scm/purchase-invoices"))],
  "/scm/purchase-returns": [list("/api/scm/purchase-returns?limit=300", count("purchaseReturns"), byId("/api/scm/purchase-returns"))],
  "/scm/products": [list("/api/scm/mfg-products", count("products"), byId("/api/scm/mfg-products"))],
  "/scm/suppliers": [list("/api/scm/suppliers?page=0&pageSize=30", count("suppliers"), byId("/api/scm/suppliers"))],
  "/scm/consignment-orders": [list("/api/scm/consignment-orders?page=0&pageSize=30", count("salesOrders"), byDoc("/api/scm/consignment-orders"))],
  "/scm/consignment-notes": [list("/api/scm/consignment-notes?page=0&pageSize=30", count("deliveryOrders"), byId("/api/scm/consignment-notes"))],
  "/scm/consignment-returns": [list("/api/scm/consignment-returns?page=0&pageSize=30", count("deliveryReturns"), byId("/api/scm/consignment-returns"))],
  "/scm/purchase-consignment-orders": [list("/api/scm/purchase-consignment-orders", count("purchaseOrders"), byId("/api/scm/purchase-consignment-orders"))],
  "/scm/purchase-consignment-receives": [list("/api/scm/purchase-consignment-receives", count("grns"), byId("/api/scm/purchase-consignment-receives"))],
  "/scm/purchase-consignment-returns": [list("/api/scm/purchase-consignment-returns", count("purchaseReturns"), byId("/api/scm/purchase-consignment-returns"))],
  "/scm/logistic-overview": [list((d) => `/api/scm/logistic-overview?from=${month(d)}&to=${d.today}`, count("weeks"))],
  "/scm/fleet-day": [list((d) => `/api/scm/trips/day?date=${d.today}`, count("trips"))],
  "/scm/delivery-planning": [list("/api/scm/delivery-planning?region=ALL&state=ALL", count("orders"))],
  "/scm/delivery-planning-driver": [list("/api/scm/delivery-planning?region=ALL&state=ALL", count("orders"))],
  "/scm/driver-problems": [list("/api/scm/delivery-problems?state=open", count("problems"))],
  "/scm/fleet": [list("/api/scm/lorries", count("lorries"))],
  "/scm/drivers": [list("/api/scm/drivers", count("drivers"))],
  "/scm/helpers": [list("/api/scm/helpers", count("helpers"))],
  "/scm/delivery-planning-regions": [list("/api/scm/delivery-planning-regions", count("regions"))],
  "/fleet-health": [list("/api/fleet-maintenance/dashboard", count("vehicles"))],
  "/scm/warehouses": [list("/api/scm/warehouse", count("warehouses"))],
  "/scm/warehouses/racks": [list("/api/scm/warehouse/cross-company", count("racks"))],
  "/scm/inventory": [list("/api/scm/inventory?showAll=true", count("balances"))],
  "/scm/dead-stock": [list("/api/scm/dead-stock/tags", count("tags"))],
  "/scm/stock-transfers": [list("/api/scm/stock-transfers", count("transfers"), byId("/api/scm/stock-transfers"))],
  "/scm/stock-takes": [list("/api/scm/stock-takes", count("takes"), byId("/api/scm/stock-takes"))],
  "/scm/stock-adjustments": [list("/api/scm/inventory/adjustments", count("adjustments"))],
  "/autocount-sync": [list("/api/scm/autocount-outbox?state=attention", count("rows"))],
  "/venture-portal-feed": [list("/api/scm/venture-portal-feed/rows?status=failed&limit=100", count("rows"))],
  "/change-log": [list("/api/scm/change-log?hours=168&author=person", count("documents"))],
  "/activity-inbox": [list("/api/notifications?unread=1&limit=20", count("feed"))],
  "/mail-center": [list("/api/mail-center/threads?status=open&mailboxes=enquiries%40example.invalid&page=1&pageSize=50", count("threads"), byId("/api/mail-center/threads"))],
  "/announcements": [list("/api/announcements", count("data"))],
  "/ai-connector": [list("/api/mcp-admin/me/approvals", count("items"))],
  "/team?tab=directory": [list("/api/users", count("users"))],
  "/team?tab=departments2": [list("/api/departments", count("departments"))],
  "/roles": [list("/api/roles", count("roles"))],
  "/titles": [list("/api/position-policy", count("positions"))],
};

/** The main create of each form, filled the way the phone form fills it. */
const CREATES = [
  ["New Sales Order", "/api/scm/mfg-sales-orders", async (get, d) => {
    const [product] = (await get("/api/scm/mfg-products")).products;
    const place = (await get("/api/scm/localities")).localities.find((l) => l.state === "Selangor");
    return {
      customerName: "Sample Customer", debtorName: "Sample Customer", phone: "+60123456789",
      address1: "1 Sample Street", customerState: place.state, city: place.city, postcode: place.postcode,
      processingDate: null, customerDeliveryDate: null, asDraft: true,
      items: [{ itemCode: product.code, itemGroup: String(product.category ?? "").toLowerCase(), description: product.name, qty: 1, unitPriceSen: 100000, variants: {} }],
    };
  }],
  ["New Project", "/api/projects", async (get, d) => {
    const [venue] = (await get("/api/projects/venues")).data;
    const [brand] = (await get("/api/projects/brands")).data;
    const [type] = (await get("/api/projects/event-types")).data;
    return {
      name: `${venue.name} sample fair`, brand, event_type_id: type.id, venue: venue.name, state: venue.state,
      start_date: addDays(d.today, 30), end_date: addDays(d.today, 33),
    };
  }],
  ["Apply for leave", "/api/attendance/leave", async (get, d) => {
    const option = (await get("/api/attendance/leave")).types.find((t) => t.paid && !t.needsAttachment && !t.needsAmount);
    return { leaveType: option.value, startDate: addDays(d.today, 45), endDate: addDays(d.today, 45), reason: "Family matter" };
  }],
  ["New Service Case", "/api/assr", async (get, d) => {
    const [order] = (await get("/api/scm/mfg-sales-orders?page=0&pageSize=30&lines=0")).salesOrders;
    return { doc_no: order.doc_no, items: [], complaint_issue: "A drawer does not close", issue_category: "Product defect(Supplier)", complained_date: d.today };
  }],
];

export async function checkScreens({ base, email, password, today = mytToday() }) {
  const failures = [];
  const d = { today };
  let token = null;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = String(res.headers.get("content-type")).includes("json");
    return { status: res.status, body: json ? await res.json() : new Uint8Array(await res.arrayBuffer()) };
  };
  const short = (r) => JSON.stringify(r.body).slice(0, 200);
  const signIn = await call("POST", "/api/auth/login", { email, password });
  if (signIn.status !== 200 || !signIn.body.token) return { failures: [`sign-in: ${signIn.status} ${short(signIn)}`], calls: 0 };
  token = signIn.body.token;

  let calls = 0;
  let opened = 0;
  for (const [path, screens] of Object.entries(SCREENS)) {
    for (const screen of screens) {
      const url = typeof screen.url === "function" ? screen.url(d) : screen.url;
      const res = await call("GET", url);
      calls += 1;
      if (res.status !== 200) { failures.push(`${path}: ${url} -> ${res.status} ${short(res)}`); continue; }
      if (!screen.rows(res.body)) { failures.push(`${path}: ${url} -> 200 with nothing to show`); continue; }
      if (!screen.one) continue;
      const rows = Object.values(res.body).find((v) => Array.isArray(v) && v.length);
      const one = screen.one(rows[0]);
      const record = await call("GET", one);
      opened += 1;
      if (record.status !== 200) failures.push(`${path}: opening ${one} -> ${record.status} ${short(record)}`);
    }
  }

  for (const picture of PICTURES) {
    const res = await call("GET", `/api/projects/attachments/${picture.key}`);
    if (res.status !== 200 || !res.body.length) failures.push(`defect photo ${picture.key} -> ${res.status}`);
  }

  const get = async (url) => (await call("GET", url)).body;
  for (const [name, url, fill] of CREATES) {
    try {
      const res = await call("POST", url, await fill(get, d));
      if (res.status !== 200 && res.status !== 201) failures.push(`${name}: ${res.status} ${short(res)}`);
    } catch (e) {
      failures.push(`${name}: the form's own lists did not fill (${e.message})`);
    }
  }

  const waiting = (await get("/api/mcp-admin/me/approvals")).items ?? [];
  for (const [decision, item] of [["approve", waiting[0]], ["reject", waiting[1]]]) {
    if (!item) { failures.push(`AI approvals: nothing to ${decision}`); continue; }
    const res = await call("POST", `/api/mcp-admin/me/approvals/${item.id}/${decision}`);
    if (res.status !== 200 || res.body.ok === false) failures.push(`AI approvals ${decision}: ${res.status} ${short(res)}`);
  }
  const left = (await get("/api/mcp-admin/me/approvals")).items ?? [];
  if (waiting.length >= 2 && left.length !== waiting.length - 2) failures.push(`AI approvals: ${left.length} still waiting after one approve and one reject of ${waiting.length}`);

  return { failures, calls, opened, creates: CREATES.length };
}
