/* What each phone menu and Profile row asks the server for when it opens, with
 * the screen's own default filters, what opening a record then asks for, and the
 * main create forms. checkScreens signs in as the reviewer against a RUNNING app,
 * goes through each demo company and reports every call that does not answer 200
 * with something to show. It WRITES (the creates, one approve and one reject in each), so it
 * is only for a throwaway database: see rehearse.mjs.
 */
import { PICTURES } from "./pictures.mjs";
import { COMPANIES, addDays, mytToday } from "./seed.mjs";

/* open(row, body): what the phone asks for when the first row is tapped, the
 * record itself and every call its screen makes after it. */
const list = (url, rows, open) => ({ url, rows, open });
const count = (key) => (body) => (key ? body?.[key] : body)?.length ?? 0;
const enc = encodeURIComponent;
const byId = (path, ...more) => (row) => [`${path}/${enc(row.id)}`, ...more.map((m) => `${path}/${enc(row.id)}/${m}`)];
const STAFF = "/api/scm/staff";
/** The phone's Sales Order page, which five lists open. */
const salesOrder = (doc) => {
  const at = `/api/scm/mfg-sales-orders/${enc(doc)}`;
  return [
    at, ...["payments", "coverage", "money", "live-lorries", "cancel-request", "payment-backdate-requests", "delivery-issues", "consignment-source", "loaners"].map((part) => `${at}/${part}`),
    `/api/scm/scan-files/so/doc/${enc(doc)}`, `${STAFF}/pickable`, `${STAFF}/pickable?onlySales=1`,
  ];
};
const month = (d) => `${d.today.slice(0, 7)}-01`;
const monthEnd = (d) => new Date(Date.UTC(Number(d.today.slice(0, 4)), Number(d.today.slice(5, 7)), 0)).toISOString().slice(0, 10);

const APPROVALS = "/api/mcp-admin/me/approvals";
/** The phone's AI Approvals shows both companies' cards in one list; each company must have its own. */
const approvalsOf = (body, d) => (body?.items ?? []).filter((it) => it.company === d.companyCode);

/** path of a menu row -> the calls its screen makes first. */
export const SCREENS = {
  "/hr/punch": [
    list("/api/attendance/me", count("recent")),
    list("/api/attendance/me/pay", (b) => (b?.estimate?.netSen > 0 && b.estimate.absentDays === 0 ? b.estimate.daysWorked : 0)),
    list("/api/attendance/leave", count("mine")),
  ],
  "/scm/sales-orders": [list("/api/scm/mfg-sales-orders?page=0&pageSize=30&sort=so_date%3Adesc&lines=0", count("salesOrders"), (row) => salesOrder(row.doc_no))],
  "/scm/amendments": [list("/api/scm/so-amendments", count("amendments"), (row) => [`/api/scm/so-amendments/${enc(row.id)}`, ...salesOrder(row.so_doc_no)])],
  "/scm/sales-orders/maintenance": [
    list("/api/scm/so-dropdown-options?includeInactive=1", (b) => Object.values(b?.options ?? {}).flat().length),
    list("/api/scm/localities", count("localities")),
    list("/api/scm/mfg-products/categories", count("categories")),
    list("/api/scm/delivery-fees", (b) => (b?.sofaLeadDays ? 1 : 0)),
  ],
  "/scm/delivery-orders": [list("/api/scm/delivery-orders-mfg?page=0&pageSize=30", count("deliveryOrders"), (row) => [...byId("/api/scm/delivery-orders-mfg", "delivery-issues", "pod-attempts", "consignment-source")(row), `/api/scm/mfg-sales-orders/${enc(row.so_doc_no)}/payments`, STAFF])],
  "/scm/sales-invoices": [list("/api/scm/sales-invoices?page=0&pageSize=30", count("salesInvoices"), (row) => [`/api/scm/sales-invoices/${enc(row.id)}`, STAFF])],
  "/scm/delivery-returns": [list("/api/scm/delivery-returns?limit=500", count("deliveryReturns"), byId("/api/scm/delivery-returns", "files"))],
  "/scm/accounting": [list("/api/scm/accounting/accounts", count("accounts"))],
  "/reports/fair-report": [list("/api/scm/reports/fair-report?stage=so", (b) => (b?.rows ?? []).filter((r) => r.selling_sen > 0).length, (row) => [`/api/scm/reports/fair-report/${enc(row.so_no)}`])],
  "/scm/payment-requests": [list("/api/scm/payment-requests", count("requests"), byId("/api/scm/payment-requests", "files"))],
  "/scm/product-requests": [list("/api/scm/product-requests", count("requests"), (row) => [...byId("/api/scm/product-requests", "files")(row), `/api/scm/product-requests/amendments?requestId=${enc(row.id)}`])],
  "/projects": [
    list("/api/projects?page=1&per_page=30", count("data"), (row) => [
      `/api/projects/${row.id}`, `/api/projects/${row.id}/activity`, `/api/projects/${row.id}/phase-photos`, "/api/projects/people", "/api/projects/sales-rep-options",
      `/api/project-sales-bills/${row.id}`, `/api/project-sales-orders/${row.id}`, `/api/project-pos-sales/${row.id}`, "/api/fleet/staff", "/api/scm/lorries",
    ]),
    list("/api/projects/brands", count("data")),
    list("/api/projects/venues", count("data")),
    list("/api/projects/event-types", count("data")),
  ],
  "/projects?view=defects": [list("/api/projects/defect-list", count("rows"), (row) => [`/api/projects/attachments/${row.r2_key}`])],
  "/assr": [list("/api/assr?page=1&per_page=30&sort_by=assr_no&sort_dir=desc", count("data"), (row) => [
    `/api/assr/${row.id}`, "/api/assr/people", `/api/assr/lookup-items/${enc(row.doc_no)}`,
    ...["issue-categories", "resolution-methods", "priorities", "product-categories"].map((l) => `/api/assr/lookups/${l}`),
  ])],
  "/scm/procurement-overview": [list((d) => `/api/scm/procurement-overview?from=${month(d)}&to=${d.today}&dueTo=${monthEnd(d)}&basis=original&scope=all`, count("lines"), (_row, body) => [`/api/scm/mfg-purchase-orders/${enc(body.lines[0].poId)}`, `/api/scm/po-so-coverage/po/${enc(body.lines[0].poId)}`, STAFF])],
  "/scm/mrp": [list("/api/scm/mrp?includeUndated=false", (b) => (b?.skus?.length ?? 0) + (b?.sofaSets?.length ?? 0))],
  "/scm/purchase-orders": [list("/api/scm/mfg-purchase-orders?page=0&pageSize=30", count("purchaseOrders"), (row) => [`/api/scm/mfg-purchase-orders/${enc(row.id)}`, `/api/scm/po-so-coverage/po/${enc(row.id)}`, STAFF])],
  "/scm/po-amendments": [list("/api/scm/po-amendments", count("amendments"), byId("/api/scm/po-amendments"))],
  "/scm/grns": [list("/api/scm/grns?page=0&pageSize=30", count("grns"), (row) => [...byId("/api/scm/grns", "files", "racks")(row), `/api/scm/po-so-coverage/grn/${enc(row.id)}`, "/api/scm/warehouse", "/api/scm/warehouse/cross-company", STAFF])],
  "/scm/purchase-invoices": [list("/api/scm/purchase-invoices?page=0&pageSize=30", count("purchaseInvoices"), (row) => [...byId("/api/scm/purchase-invoices", "files")(row), `/api/scm/po-so-coverage/pi/${enc(row.id)}`, STAFF])],
  "/scm/purchase-returns": [list("/api/scm/purchase-returns?limit=300", count("purchaseReturns"), byId("/api/scm/purchase-returns", "files"))],
  "/scm/products": [list("/api/scm/mfg-products", count("products"), byId("/api/scm/mfg-products"))],
  "/scm/suppliers": [list("/api/scm/suppliers?page=0&pageSize=30", count("suppliers"), byId("/api/scm/suppliers"))],
  "/scm/consignment-orders": [list("/api/scm/consignment-orders?page=0&pageSize=30", count("salesOrders"), (row) => [`/api/scm/consignment-orders/${enc(row.doc_no)}`, `/api/scm/consignment-orders/${enc(row.doc_no)}/so-links`, STAFF])],
  "/scm/consignment-notes": [list("/api/scm/consignment-notes?page=0&pageSize=30", count("deliveryOrders"), (row) => [...byId("/api/scm/consignment-notes", "so-links")(row), `/api/scm/consignment-notes/on-loan?noteId=${enc(row.id)}`, STAFF])],
  "/scm/consignment-returns": [list("/api/scm/consignment-returns?page=0&pageSize=30", count("deliveryReturns"), byId("/api/scm/consignment-returns"))],
  "/scm/purchase-consignment-orders": [list("/api/scm/purchase-consignment-orders", count("purchaseOrders"), byId("/api/scm/purchase-consignment-orders", "sold"))],
  "/scm/purchase-consignment-receives": [list("/api/scm/purchase-consignment-receives", count("grns"), byId("/api/scm/purchase-consignment-receives", "assigned", "sold"))],
  "/scm/purchase-consignment-returns": [list("/api/scm/purchase-consignment-returns", count("purchaseReturns"), byId("/api/scm/purchase-consignment-returns"))],
  "/scm/logistic-overview": [list((d) => `/api/scm/logistic-overview?from=${month(d)}&to=${d.today}`, count("weeks"))],
  "/scm/fleet-day": [list((d) => `/api/scm/trips/day?date=${d.today}`, count("trips"))],
  "/scm/delivery-planning": [list("/api/scm/delivery-planning?region=ALL&state=ALL", count("orders"), (_row, body) => {
    const stop = body.orders.find((o) => o.related_do_nos?.length);
    return [`/api/scm/delivery-planning/${enc(stop.so_doc_no)}/lines`, `/api/scm/delivery-planning/do/${enc(stop.related_do_nos[0])}/pod`, "/api/scm/localities"];
  })],
  "/scm/delivery-planning-driver": [list("/api/scm/delivery-planning?region=ALL&state=ALL", count("orders"), (_row, body) => {
    const stop = body.orders.find((o) => o.related_do_nos?.length);
    return [`/api/scm/delivery-planning/${enc(stop.so_doc_no)}/lines`, `/api/scm/delivery-planning/do/${enc(stop.related_do_nos[0])}/pod`, "/api/scm/localities"];
  })],
  "/scm/driver-problems": [list("/api/scm/delivery-problems?state=open", count("problems"), (row) => salesOrder(row.soDocNo))],
  "/scm/fleet": [list("/api/scm/lorries", count("lorries"))],
  "/scm/drivers": [list("/api/scm/drivers", count("drivers"))],
  "/scm/helpers": [list("/api/scm/helpers", count("helpers"))],
  "/scm/delivery-planning-regions": [list("/api/scm/delivery-planning-regions", count("regions"))],
  "/fleet-health": [list("/api/fleet-maintenance/dashboard", count("vehicles"))],
  "/scm/warehouses": [list("/api/scm/warehouse", count("warehouses"))],
  "/scm/warehouses/racks": [list("/api/scm/warehouse/cross-company", count("racks"))],
  "/scm/inventory": [list("/api/scm/inventory?showAll=true", count("balances"), (_row, body) => {
    const code = enc(body.balances.find((b) => b.qty > 0)?.item_code ?? body.balances[0].item_code);
    return [`/api/scm/inventory/movements?itemCode=${code}`, `/api/scm/inventory/breakdown/${code}`, `/api/scm/inventory/reservations?itemCode=${code}`, "/api/scm/inventory/warehouses"];
  })],
  "/scm/dead-stock": [list("/api/scm/dead-stock/tags", count("tags"))],
  "/scm/stock-transfers": [list("/api/scm/stock-transfers", count("transfers"), (row) => [`/api/scm/stock-transfers/${enc(row.id)}`, "/api/scm/warehouse/cross-company", STAFF])],
  "/scm/stock-takes": [list("/api/scm/stock-takes", count("takes"), byId("/api/scm/stock-takes"))],
  "/scm/stock-adjustments": [list("/api/scm/inventory/adjustments", count("adjustments"), byId("/api/scm/inventory/adjustments"))],
  "/autocount-sync": [list("/api/scm/autocount-outbox?state=attention", count("rows"))],
  "/venture-portal-feed": [list("/api/scm/venture-portal-feed/rows?status=failed&limit=100", count("rows"))],
  "/change-log": [list("/api/scm/change-log?hours=168&author=person", count("documents"))],
  "/activity-inbox": [list("/api/notifications?unread=1&limit=20", count("feed"))],
  "/mail-center": [list((d) => `/api/mail-center/threads?status=open&mailboxes=${enc(d.company.mailbox)}&page=1&pageSize=50`, count("threads"), byId("/api/mail-center/threads"))],
  "/announcements": [list("/api/announcements", count("data"), (row) => [`/api/announcements/${enc(row.id)}/acks`])],
  "/ai-connector": [list(`${APPROVALS}/list?state=waiting`, (b, d) => approvalsOf(b, d).length)],
  "/team?tab=reports": [list("/api/content-reports", count("data"))],
  "/team?tab=directory": [list("/api/users", count("users"), (row) => [`/api/pos/admin-pin-status/${row.id}`, `/api/field-pin/${row.id}`, `/api/users/${row.id}/full-access-granter`])],
  "/team?tab=departments2": [list("/api/departments", count("departments"))],
  "/roles": [list("/api/roles", count("roles"))],
  "/titles": [list("/api/position-policy", count("positions"))],
  // These two are answered by the review Worker's stand-ins.
  "/it-support": [list("/api/it-support/tickets", count("tickets"), (row) => [`/api/it-support/tickets/${enc(row.code)}`])],
  "/meetings": [
    list("/api/meetings/bootstrap", count("rooms")),
    list((d) => `/api/meetings/calendar?from=${month(d)}T00:00:00Z&to=${addDays(d.today, 40)}T00:00:00Z`, count("meetings"), (row) => [`/api/meetings/meetings/${row.id}`]),
  ],
};

/** The fair the phone form offers today, or a throw when none is running. */
async function runningFair(get) {
  const { running, venues } = await get("/api/scm/mfg-sales-orders/fair-options");
  const event = running?.[0];
  const venue = event && venues.find((v) => v.name === event.venue);
  if (!venue) throw new Error("no fair is running today");
  return { event, venue, venues };
}

/** The place the phone form opens on (the keyer's own fair, else the bound venue) must be one of this company's, or none. */
async function openingPlace(get, venues) {
  const { event } = await get("/api/scm/mfg-sales-orders/fair-default");
  const venueName = event?.venue ?? (await get("/api/scm/mfg-sales-orders/active-venue")).venueName;
  if (venueName && !venues.some((v) => v.name === venueName)) throw new Error(`it opens on ${venueName}, a place of another company`);
}

/** Approve one waiting AI change and reject another, off the list the phone shows, then find both where the phone puts them. */
async function decideApprovals(get, d, call, fail) {
  const listed = async (state) => approvalsOf(await get(`${APPROVALS}/list?state=${state}`), d);
  const waiting = await listed("waiting");
  for (const [i, [decision, state]] of [["approve", "done"], ["reject", "rejected"]].entries()) {
    const item = waiting[i];
    if (!item) { fail(`AI approvals: nothing to ${decision}`); continue; }
    const res = await call("POST", `${APPROVALS}/${enc(item.id)}/${decision}`);
    if (res.status !== 200 || res.body.ok === false) fail(`AI approvals ${decision}: ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
    const after = (await listed(state)).find((it) => it.id === item.id);
    // The phone's Done also holds an approved change that did not go through.
    if (after?.state !== state) fail(`AI approvals: after ${decision} the change is ${after?.state ?? "not listed"} under ${state}`);
  }
  // Approve all: the phone sends the ids together, to an address that checks their form.
  const rest = waiting.slice(2).map((it) => it.id);
  if (!rest.length) { fail("AI approvals: nothing left to approve together"); return; }
  const all = await call("POST", `${APPROVALS}/bulk`, { ids: rest, decision: "approve" });
  const undone = (all.body?.results ?? []).filter((x) => !x.ok);
  if (all.status !== 200 || all.body?.results?.length !== rest.length || undone.length) fail(`AI approvals approve all: ${all.status} ${JSON.stringify(all.body).slice(0, 300)}`);
  const left = (await listed("waiting")).length;
  if (left) fail(`AI approvals: ${left} still waiting after every one was decided`);
}

/** New Sales Order as MobileNewSO sends it: the dry run the form shows its
 *  "Can't save" list from, then a confirmed order (not a draft). */
async function newSalesOrder(get, d, post) {
  const { event, venue, venues } = await runningFair(get);
  await openingPlace(get, venues);
  const [product] = (await get("/api/scm/mfg-products")).products;
  const me = (await get("/api/scm/staff/pickable?onlySales=1")).staff.find((p) => p.name === d.me);
  const place = (await get("/api/scm/localities")).localities.find((l) => l.state === "Selangor" && l.warehouseId) ??
    (await get("/api/scm/localities")).localities.find((l) => l.state === "Selangor");
  const fair = { fairOrganizer: event.organizer, fairStart: event.startDate, fairEnd: event.endDate, fairDate: d.today };
  const line = { itemCode: product.code, itemGroup: String(product.category ?? "").toLowerCase(), description: product.name, unitPriceSen: 100000 };
  const salesLocation = `${d.company.tag}-WH1`;
  const dry = await post("/api/scm/mfg-sales-orders/validate", {
    debtorName: "Sample Customer", phone: "+60123456789", items: [{ ...line, variants: {}, qty: "1" }], asDraft: false, isEdit: false,
    hasVenue: true, ...fair, noFair: false, fairWhy: null, hasSalesperson: !!me, companyCode: d.companyCode, salesLocation,
    customerState: place.state, customerCountry: "Malaysia", confirmingDraft: false, processingDate: "", customerDeliveryDate: "",
    fillAddressLater: false, address1: "1 Sample Street", postcode: place.postcode, origProcessingDate: "", origDeliveryDate: "",
    origPhone: "", origItemGroups: [], payments: [],
  });
  if (dry.status !== 200 || dry.body.problems.length) throw new Error(`the form cannot save: ${JSON.stringify(dry.body).slice(0, 200)}`);
  return {
    customerName: "Sample Customer", debtorName: "Sample Customer", phone: "+60123456789", customerType: "NEW",
    venueId: venue.id, venue: venue.name, salespersonId: me.id, address1: "1 Sample Street", customerState: place.state,
    city: place.city, postcode: place.postcode, salesLocation, processingDate: null, customerDeliveryDate: null, ...fair, asDraft: false,
    items: [{ ...line, qty: 1, lineDeliveryDate: null, lineDeliveryDateOverridden: false, remark: "" }],
  };
}

/** The main create of each form, filled the way the phone form fills it. */
const CREATES = [
  ["New Sales Order", "/api/scm/mfg-sales-orders", newSalesOrder],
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
  let token = null;
  let company = COMPANIES[0];
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}`, "x-company-id": String(company.co) } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = String(res.headers.get("content-type")).includes("json");
    return { status: res.status, body: json ? await res.json() : new Uint8Array(await res.arrayBuffer()) };
  };
  const short = (r) => JSON.stringify(r.body).slice(0, 200);
  const signIn = await call("POST", "/api/auth/login", { email, password });
  if (signIn.status !== 200 || !signIn.body.token) return { failures: [`sign-in: ${signIn.status} ${short(signIn)}`], calls: 0 };
  token = signIn.body.token;
  const me = (await call("GET", "/api/auth/me")).body.user?.name;
  const companies = (await call("GET", "/api/companies")).body;
  const codeOf = (co) => (companies.companies ?? companies.data ?? []).find((c) => Number(c.id) === co)?.code;

  let calls = 0;
  let opened = 0;
  const get = async (url) => (await call("GET", url)).body;
  const post = (url, body) => call("POST", url, body);
  for (company of COMPANIES) {
    const d = { today, company, me, companyCode: codeOf(company.co) };
    const fail = (line) => failures.push(`${company.tag} ${line}`);
    for (const [path, screens] of Object.entries(SCREENS)) {
      for (const screen of screens) {
        const url = typeof screen.url === "function" ? screen.url(d) : screen.url;
        const res = await call("GET", url);
        calls += 1;
        if (res.status !== 200) { fail(`${path}: ${url} -> ${res.status} ${short(res)}`); continue; }
        if (!screen.rows(res.body, d)) { fail(`${path}: ${url} -> 200 with nothing to show`); continue; }
        if (!screen.open) continue;
        const rows = Object.values(res.body).find((v) => Array.isArray(v) && v.length);
        let follow;
        try { follow = screen.open(rows[0], res.body); } catch (e) { fail(`${path}: its list gives nothing to open (${e.message})`); continue; }
        opened += 1;
        for (const next of follow) {
          const record = await call("GET", next);
          if (record.status !== 200) fail(`${path}: opening ${next} -> ${record.status} ${short(record)}`);
        }
      }
    }

    for (const [name, url, fill] of CREATES) {
      try {
        const res = await call("POST", url, await fill(get, d, post));
        if (res.status !== 200 && res.status !== 201) fail(`${name}: ${res.status} ${short(res)}`);
      } catch (e) {
        fail(`${name}: the form's own lists did not fill (${e.message})`);
      }
    }

    for (const picture of PICTURES.filter((p) => p.co === company.co)) {
      const res = await call("GET", `/api/projects/attachments/${picture.key}`);
      if (res.status !== 200 || !res.body.length) fail(`defect photo ${picture.key} -> ${res.status}`);
    }

    await decideApprovals(get, d, call, fail);
  }

  return { failures, calls, opened, creates: CREATES.length * COMPANIES.length };
}
