// The review copy's invented records: something on every phone menu screen.
// Loaded by build.mjs into the copy, and by tests-pg into a local schema.
//
// Every value here is made up. Addresses end in .invalid, no record carries a
// phone, identity, bank or card number, and the password hash and the review
// address come from the caller.
//
// Dates hang off the build day (Malaysia). What a reviewer would do (punch,
// deliver, approve, count) is never dated today or later; only work still open
// is. The reviewer's own run has stops for today and the following days, so it
// is not empty when the review happens after the build.
//
// Adding a phone menu row: add its path to MENU_CHECKS below and the rows its
// screen reads. backend/tests/reviewSeedMenu.test.mjs fails until you do.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { splitSqlStatements } from "../lib/split-sql.mjs";
import { PICTURES } from "./pictures.mjs";

export const REVIEWER_NAME = "Store Reviewer";
export const DRIVER_DAYS = 14;

/** Today in Malaysia, as YYYY-MM-DD. */
export function mytToday(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const n = (i) => String(i).padStart(3, "0");
const range = (count) => Array.from({ length: count }, (_, i) => i + 1);
const LORRY_NUMBERS = ["1001", "1002"];
const CUSTOMERS = ["Aster Home Studio", "Bayfield Residence", "Cedar Lane Family", "Dahlia Apartments", "Elm Court Office", "Fern Valley Retreat"];
const SUPPLIERS = ["Northwind Timber Works", "Sunrise Foam Supplies", "Harbour Fabric House"];
const COLLEAGUES = [
  ["Alex Tan", "Sales Executive", "Sales"],
  ["Bina Rao", "Sales Executive", "Sales"],
  ["Chen Wei", "Driver", "Logistics"],
  ["Devi Kumar", "Helper", "Logistics"],
  ["Evan Lim", "Storekeeper", "Warehouse"],
  ["Farah Idris", "Purchaser", "Procurement"],
];
// code, name, category, sell price (sen), cost (sen)
const PRODUCTS = [
  ["DEMO-SOFA-1", "Harbour 1-Seater Sofa", "SOFA", 129000, 61000],
  ["DEMO-SOFA-3", "Harbour 3-Seater Sofa", "SOFA", 259000, 128000],
  ["DEMO-BED-Q", "Willow Bedframe Queen", "BEDFRAME", 149000, 68000],
  ["DEMO-BED-K", "Willow Bedframe King", "BEDFRAME", 179000, 82000],
  ["DEMO-MAT-Q", "Cloudrest Mattress Queen", "MATTRESS", 119000, 52000],
  ["DEMO-MAT-K", "Cloudrest Mattress King", "MATTRESS", 139000, 63000],
  ["DEMO-PILLOW", "Cloudrest Pillow", "ACCESSORY", 6900, 2400],
  ["DEMO-CUSHION", "Harbour Cushion", "ACCESSORY", 4900, 1700],
  ["DEMO-SIDE", "Willow Side Table", "ACCESSORY", 29900, 12800],
  ["DEMO-OTTO", "Harbour Ottoman", "SOFA", 49900, 21000],
  ["DEMO-HEAD", "Willow Headboard", "BEDFRAME", 39900, 17000],
  ["DEMO-PROT", "Mattress Protector", "ACCESSORY", 8900, 3100],
];

/** The demo companies, in build order. The second is a smaller set of the same parts. */
export const COMPANIES = [
  { co: 1, tag: "DEMO", hall: "Demo Exhibition Hall", mailbox: "enquiries@example.invalid", driverDays: DRIVER_DAYS, brands: ["Demo Living", "Demo Sleep"] },
  { co: 2, tag: "DEMO2", hall: "Demo Outlet Hall", mailbox: "outlet@example.invalid", driverDays: 2, brands: ["Demo Outlet Living", "Demo Outlet Sleep"] },
];

/** Which of an order's per-category money columns a product belongs to; the Sales Report adds these up. */
const MONEY_GROUP = { SOFA: "mattress_sofa", MATTRESS: "mattress_sofa", BEDFRAME: "bedframe", ACCESSORY: "accessories" };
function orderMoney(category, price, cost, qty) {
  const group = MONEY_GROUP[category];
  return {
    [`${group}_sen`]: price * qty, [`${group}_cost_sen`]: cost * qty,
    local_total_sen: price * qty, total_revenue_sen: price * qty, total_cost_sen: cost * qty, total_margin_sen: (price - cost) * qty,
  };
}

const migration = (name) => splitSqlStatements(readFileSync(new URL(`../../src/db/migrations-pg/${name}`, import.meta.url), "utf8"));
/** A statement's text with its leading comment lines taken off. */
const bare = (statement) => statement.replace(/^(\s*--[^\n]*\n)+/, "").trim();

/**
 * Runs `work` with every listed table that has a company_id and no default for it
 * filling in the demo company, then takes the default off again. For statements
 * written before the column existed.
 */
async function inCompany(tx, tables, companyId, work) {
  const set = [];
  for (const table of tables) {
    const [schema, name] = table.split(".");
    const [column] = await tx`SELECT column_default AS d FROM information_schema.columns
      WHERE table_schema = ${schema} AND table_name = ${name} AND column_name = 'company_id'`;
    if (column && column.d === null) set.push(table);
  }
  for (const table of set) await tx.unsafe(`ALTER TABLE ${table} ALTER COLUMN company_id SET DEFAULT ${Number(companyId)}`);
  await work();
  for (const table of set) await tx.unsafe(`ALTER TABLE ${table} ALTER COLUMN company_id DROP DEFAULT`);
}

/** One row in, its values back. Objects and arrays that are not SQL arrays go in with tx.json by the caller. */
async function put(tx, table, row) {
  const [made] = await tx`INSERT INTO ${tx(table)} ${tx(row)} RETURNING *`;
  return made;
}

/** The form the connector gives its ids: Approve all and Reject all accept no other. */
export const approvalId = (tag, i) => `mcpx_${tag}_approval_${i}`.toLowerCase();

/** A sales report as staff paste it into a fair's chat. */
export const salesReport = (company, fair) =>
  [1, 2].map((line) => `${line}. DEMO${company}${fair + 1}${line} RM${1500 * line} Demo Sales`).join("\n");

/**
 * One change of one field, stored as the AI connector stores a proposal (src/services/mcp-route-writes.ts;
 * tests/reviewSeedMenu.test.mjs holds the two equal). `stamp` is the record's updated_at as JSON: Approve
 * refuses a record that moved since.
 */
export function proposedChange({ company, path, beforePath, routeKey, module, field, from, to, stamp, risk, headline, expiresAt }) {
  return {
    company, method: "PATCH", path, body: { [field]: to }, beforePath,
    fingerprint: { [field]: JSON.stringify(from), updated_at: stamp }, tier: "high", module, routeKey, expiresAt,
    summary: [
      `PATCH ${path}`, `Company: ${company}`,
      `Module: ${module}; risk: high (${risk}): it is finished only by your own Approve click on the approval list in the ERP`,
      "Changes:", `- ${field}: ${from} -> ${to}`,
    ].join("\n"),
    recipients: [], headline, reviewPin: "",
  };
}

/** The parts, in order. Each may read what an earlier one left on `ctx`. */
export const SECTIONS = [
  ["companies and people", async (tx, ctx) => {
    await put(tx, "public.companies", { id: 1, code: "HOUZS", name: "Demo Furniture Sdn Bhd", is_active: 1 });
    await put(tx, "public.companies", { id: 2, code: "2990", name: "Demo Outlet Sdn Bhd", is_active: 1 });

    ctx.departments = {};
    for (const [i, name] of ["Management", "Sales", "Logistics", "Warehouse", "Procurement"].entries()) {
      ctx.departments[name] = (await put(tx, "public.departments", { name, color: "slate", sort_order: i + 1 })).id;
    }
    ctx.positions = {};
    for (const [i, [name, department]] of [
      ["Super Admin", "Management"], ["Sales Executive", "Sales"], ["Driver", "Logistics"],
      ["Helper", "Logistics"], ["Storekeeper", "Warehouse"], ["Purchaser", "Procurement"],
    ].entries()) {
      const slug = name.toLowerCase().replace(/ /g, "-");
      ctx.positions[name] = (await put(tx, "public.positions", {
        slug, name, department_id: ctx.departments[department], sort_order: (i + 1) * 10, active: 1,
      })).id;
    }
    const role = async (name, permissions) =>
      (await put(tx, "public.roles", { name, description: "Demo role", permissions, is_system: 0, scope_to_pic: 0 })).id;
    const adminRole = await role("Demo Administrator", '["*"]');
    const staffRole = await role("Demo Staff", "[]");

    const person = async (email, name, position, department, roleId, extra = {}) => {
      const u = await put(tx, "public.users", {
        email, name, role_id: roleId, position_id: ctx.positions[position],
        department_id: ctx.departments[department], status: "active",
        joined_at: `${addDays(ctx.today, -200)} 01:00:00`, ...extra,
      });
      for (const company of [1, 2]) await put(tx, "public.user_companies", { user_id: u.id, company_id: company });
      return u.id;
    };
    ctx.reviewer = await person(ctx.reviewerEmail, REVIEWER_NAME, "Super Admin", "Management", adminRole, { password_hash: ctx.passwordHash, can_create_projects: 1 });
    // The stock screens file what they create under this one system account.
    await tx`INSERT INTO scm.staff (id, staff_code, name, role, initials, color, active)
      VALUES ('00000000-0000-4000-8000-000000000001', 'SYSTEM', 'System', 'super_admin', 'SY', '#64748b', true)
      ON CONFLICT DO NOTHING`;
    ctx.colleagues = [];
    for (const [name, position, department] of COLLEAGUES) {
      const email = `${name.toLowerCase().replace(/ /g, ".")}@example.invalid`;
      ctx.colleagues.push(await person(email, name, position, department, staffRole, { manager_id: ctx.reviewer }));
    }
    const staff = await tx`SELECT id, user_id FROM scm.staff WHERE user_id IN ${tx([ctx.reviewer, ...ctx.colleagues])}`;
    ctx.staff = Object.fromEntries(staff.map((s) => [s.user_id, s.id]));
    ctx.me = ctx.staff[ctx.reviewer];
    if (!ctx.me) throw new Error("the staff-account sync made no scm.staff row for the reviewer");

  }, "once"],

  ["attendance, leave, overtime and pay", async (tx, ctx) => {
    ctx.employees = [];
    for (const [i, userId] of [ctx.reviewer, ...ctx.colleagues].entries()) {
      ctx.employees.push((await put(tx, "public.hr_employees", {
        company_id: ctx.co, emp_no: `${ctx.tag}-EMP-${i + 1}`, name: i ? COLLEAGUES[i - 1][0] : REVIEWER_NAME,
        user_id: userId, position: i ? COLLEAGUES[i - 1][1] : "Super Admin",
        join_date: addDays(ctx.today, -200), basic_salary_sen: 300000,
      })).id);
    }
    // Past days only: the reviewer's clock for today is theirs to use. Punches sit on the shift's start and
    // end (08:00 to 18:00 Malaysia). Pay reads the reviewer's approved hours over the whole cycle, which
    // starts inside the month before, so theirs go back to its first day.
    const cycleStart = `${addDays(`${ctx.today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
    for (let back = 1; back <= 70; back += 1) {
      const day = addDays(ctx.today, -back);
      if (day < cycleStart) break;
      if (new Date(`${day}T00:00:00Z`).getUTCDay() === 0) continue;
      for (const [i, employee] of ctx.employees.slice(0, 3).entries()) {
        if (i && back > 14) continue;
        const punch = await put(tx, "public.hr_attendance", {
          company_id: ctx.co, employee_id: employee, work_date: day,
          clock_in_at: `${day}T00:00:00Z`, clock_out_at: `${day}T10:00:00Z`, status: "PRESENT", in_source: "PHONE", out_source: "PHONE",
        });
        await put(tx, "public.hr_working_hours", {
          company_id: ctx.co, attendance_id: punch.id, employee_id: employee, work_date: day, hours: 9, source: "AUTO",
        });
      }
    }
    const [mine, second] = ctx.employees;
    for (const [employee, from, status] of [[mine, -20, "APPROVED"], [mine, 21, "PENDING"], [second, 10, "PENDING"], [ctx.employees[2], 15, "PENDING"]]) {
      await put(tx, "public.hr_leave_requests", {
        company_id: ctx.co, employee_id: employee, leave_status: "ANNUAL_LEAVE",
        start_date: addDays(ctx.today, from), end_date: addDays(ctx.today, from), reason: "Family matter", status,
      });
    }
    for (const [employee, back] of [[mine, 6], [second, 4], [ctx.employees[2], 3]]) {
      await put(tx, "public.hr_ot_claims", {
        company_id: ctx.co, employee_id: employee, work_date: addDays(ctx.today, -back),
        start_min: 1080, end_min: 1200, note: "Stock arrival", status: "PENDING",
      });
      await put(tx, "public.hr_punch_corrections", {
        company_id: ctx.co, employee_id: employee, work_date: addDays(ctx.today, -back - 2),
        req_in_min: 540, req_out_min: 1080, reason: "Forgot to punch out", status: "PENDING",
      });
    }
    const lastMonth = addDays(`${ctx.today.slice(0, 7)}-01`, -1).slice(0, 7);
    await put(tx, "public.hr_payslips", {
      company_id: ctx.co, employee_id: mine, period: lastMonth, status: "PAID", emp_no: `${ctx.tag}-EMP-1`,
      employee_name: REVIEWER_NAME, pay_mode: "MONTHLY", full_salary_sen: 300000, basic_earned_sen: 300000,
      gross_sen: 300000, net_sen: 300000, pcb_status: "DISABLED", approved_at: `${lastMonth}-27T02:00:00Z`,
      paid_at: `${lastMonth}-28T02:00:00Z`,
    });
  }],

  ["warehouses, products, suppliers and customers", async (tx, ctx) => {
    ctx.warehouses = [];
    for (const [code, name, isDefault] of [[`${ctx.tag}-WH1`, "Demo Central Warehouse", true], [`${ctx.tag}-WH2`, "Demo North Store", false]]) {
      ctx.warehouses.push((await put(tx, "scm.warehouses", {
        company_id: ctx.co, code, name, type: "warehouse", is_active: true, is_default: isDefault,
        country: "Malaysia", state: "Selangor", city: "Demo Town",
      })).id);
    }
    for (const [code, name, category, price, cost] of PRODUCTS) {
      await put(tx, "scm.mfg_products", {
        id: `${ctx.tag}-${code}`.toLowerCase(), company_id: ctx.co, code, name, category, status: "ACTIVE",
        sell_price_sen: price, cost_price_sen: cost, base_price_sen: cost, pos_active: true,
      });
    }
    ctx.suppliers = [];
    for (const [i, name] of SUPPLIERS.entries()) {
      ctx.suppliers.push((await put(tx, "scm.suppliers", {
        company_id: ctx.co, code: `${ctx.tag}-SUP-${i + 1}`, name, status: "ACTIVE",
        email: `orders${i + 1}@example.invalid`, country: "Malaysia", currency: "MYR", for_purchasing: true,
      })).id);
    }
    ctx.customers = [];
    for (const [i, name] of CUSTOMERS.entries()) {
      ctx.customers.push({ name, id: (await put(tx, "scm.customers", {
        company_id: ctx.co, name, customer_code: `${ctx.tag}-C${n(i + 1)}`, address: `${i + 1} Example Street`, city: "Demo Town", state: "Selangor",
      })).id });
    }
    await put(tx, "scm.state_warehouse_mappings", { company_id: ctx.co, state: "Selangor", warehouse_id: ctx.warehouses[0] });
    for (const [category, value, label] of [
      ["customer_type", "NEW", "New customer"], ["customer_type", "EXISTING", "Existing customer"],
      ["building_type", "Condo", "Condo"], ["building_type", "Landed", "Landed"],
      ["venue", `${ctx.tag}-HALL`, ctx.hall], ["payment_method", "CASH", "Cash"],
    ]) {
      await put(tx, "scm.so_dropdown_options", { company_id: ctx.co, category, value, label, sort_order: 1 });
    }
    for (const [i, [code, name, type]] of [
      ["1000", "Cash on Hand", "ASSET"], ["1010", "Demo Bank Current", "ASSET"], ["1100", "Accounts Receivable", "ASSET"],
      ["1200", "Inventory", "ASSET"], ["2000", "Accounts Payable", "LIABILITY"], ["3000", "Owner Equity", "EQUITY"],
      ["4000", "Sales Revenue", "INCOME"], ["5000", "Cost of Goods Sold", "EXPENSE"], ["5100", "Operating Expense", "EXPENSE"],
    ].entries()) {
      await put(tx, "scm.accounts", { company_id: ctx.co, account_code: code, account_name: name, account_type: type, is_active: true, acc_money: i < 2 });
    }
  }],

  ["reference lists", async (tx, ctx) => {
    // The addresses a New Sales Order picks from, and the product options pools: the repository's own
    // reference rows. Only their INSERT and UPDATE statements are run, never a DELETE.
    for (const file of ctx.first ? ["0022_scm_seed_reference_data.sql", "0181_scm_seed_cn_sg_localities.sql", "20260911T1745_scm_seed_melaka_postcodes.sql"] : []) {
      for (const statement of migration(file).map(bare).filter((t) => /^INSERT INTO scm\.my_localities/i.test(t))) {
        await tx.unsafe(statement.replace(/ON CONFLICT\s*\([^)]*\)/i, "ON CONFLICT"));
      }
    }
    await inCompany(tx, ["scm.maintenance_config_history"], ctx.co, async () => {
      const pools = [
        ...migration("0022_scm_seed_reference_data.sql").map(bare).filter((t) => /^INSERT INTO scm\.maintenance_config_history/i.test(t)),
        ...["0027_scm_seed_maintenance_pools.sql", "0029_scm_seed_full_maintenance_config.sql"]
          .flatMap((f) => migration(f).map(bare).filter((t) => /^UPDATE scm\.maintenance_config_history/i.test(t))),
      ];
      for (const statement of pools) await tx.unsafe(statement.replace(/Centi"/g, 'Sen"').replace(/ON CONFLICT\s*\([^)]*\)/i, "ON CONFLICT"));
    });
    for (const [code, name, symbol, rate] of [["MYR", "Ringgit", "RM", 1], ["USD", "US Dollar", "US$", 4.5], ["RMB", "Renminbi", "RMB", 0.62]]) {
      const currency = { company_id: ctx.co, code, name, symbol, rate_to_myr: rate, is_active: true };
      await tx`INSERT INTO scm.currencies ${tx(currency)} ON CONFLICT DO NOTHING`;
    }
    if (ctx.first) for (const [code, name] of [["SOFA", "Sofa"], ["BEDFRAME", "Bedframe"], ["MATTRESS", "Mattress"], ["ACCESSORY", "Accessory"], ["SERVICE", "Service"]]) {
      await put(tx, "scm.acc_item_groups", { code, name, is_active: true });
    }
    await put(tx, "scm.addons", { company_id: ctx.co, id: `${ctx.tag}-assembly`.toLowerCase(), label: "Assembly", icon: "tool", kind: "flat", price: 50, enabled: true });
    const delivery = { company_id: ctx.co, id: ctx.co, base_fee: 0, cross_category_fee: 0, mattress_bedframe_lead_days: 7, sofa_lead_days: 21 };
    await tx`INSERT INTO scm.delivery_fee_config ${tx(delivery)} ON CONFLICT DO NOTHING`;
    if (ctx.first) for (const [code, label] of [["SOP", "Procedure"], ["NOTICE", "Notice"]]) {
      await put(tx, "public.document_types", { code, label, attachment_required: 0, is_active: 1, created_at: `${ctx.today} 01:00:00` });
    }
    for (const [i, name] of ctx.brands.entries()) {
      await put(tx, "public.project_brands", { company_id: ctx.co, name, color: ["0f766e", "1d4ed8"][i], sort_order: i + 1, active: 1 });
    }
    if (ctx.first) for (const [i, [slug, name]] of [["fair", "Fair"], ["roadshow", "Roadshow"]].entries()) {
      await put(tx, "public.project_event_types", { slug, name, sort_order: i + 1, active: 1 });
    }
    if (ctx.first) await put(tx, "public.project_organizers", { name: "Demo Expo Organiser", active: 1 });
    if (ctx.first) await put(tx, "public.project_contractors", { name: "Demo Booth Builder", active: 1 });
    if (ctx.first) await put(tx, "public.assr_product_categories", { slug: "sofa", name: "Sofa", sort_order: 1, active: 1 });
  }],

  ["projects and fairs", async (tx, ctx) => {
    const venue = await put(tx, "public.project_venues", { company_id: ctx.co, name: ctx.hall, state: "Selangor", active: 1 });
    ctx.projects = [];
    for (const [i, [code, name, stage, from, days]] of [
      [`${ctx.tag}-FAIR-1`, "Demo Home Fair (last month)", "completed", -40, 3],
      // The order form opens on the hall of the reviewer's running fair that started last, whichever company
      // it belongs to. The first company's form then fills in its own fair; the second's does not, so the
      // second's fair starts later and ends on the same day.
      [`${ctx.tag}-FAIR-2`, "Demo Living Expo", "live", ctx.first ? -1 : 0, ctx.first ? 6 : 5],
      [`${ctx.tag}-FAIR-3`, "Demo Furniture Week", "setup", 25, 4],
    ].entries()) {
      const p = await put(tx, "public.projects", {
        company_id: ctx.co, code, name, stage, start_date: addDays(ctx.today, from), end_date: addDays(ctx.today, from + days),
        venue: venue.name, state: "Selangor", pic_id: ctx.reviewer, created_by: ctx.reviewer,
        organizer: "Demo Expo Organiser", brand: ctx.brands[i % 2],
      });
      ctx.projects.push(p.id);
      const section = await put(tx, "public.project_checklist_sections", { company_id: ctx.co, project_id: p.id, name: "Preparation", sort_order: 1 });
      for (const [seq, title] of ["Confirm booth layout", "Arrange lorry", "Print price tags"].entries()) {
        await put(tx, "public.project_checklist", {
          company_id: ctx.co, project_id: p.id, section_id: section.id, seq: seq + 1, title,
          status: stage === "completed" ? "done" : "pending", due_date: addDays(ctx.today, from - 2),
        });
      }
      await put(tx, "public.project_activity", { project_id: p.id, action: "created", user_id: ctx.colleagues[0], note: "Fair added" });
      // The evening sales report, read from the fair's chat: one bill per line. Without one, the fair's
      // Sales report box is empty and says whose messages count.
      await put(tx, "public.project_activity", { project_id: p.id, action: "note", user_id: ctx.reviewer, note: salesReport(ctx.co, i) });
    }
    // Staff reports lists the chat messages staff reported; it never shows a person the reports about themselves.
    for (const [i, [note, reason, comment]] of [
      ["Anyone selling a second-hand bicycle?", "spam", "Not about this fair"],
      ["Demo message sent to the wrong fair.", "other", "Please check with the team"],
    ].entries()) {
      const message = await put(tx, "public.project_activity", { project_id: ctx.projects[1], action: "note", user_id: ctx.colleagues[2], note });
      await put(tx, "public.content_reports", {
        company_id: ctx.co, surface: "project_chat", target_kind: "message", message_ref: String(message.id), project_id: ctx.projects[1],
        reported_user_id: ctx.colleagues[2], reporter_user_id: ctx.colleagues[i], reason, note: comment, excerpt: note,
      });
    }
    // Sales Attending on the running fair: what the New Sales Order form fills the Fair box from.
    ctx.salesRep ??= (await put(tx, "public.sales_reps", { code: "DEMO-REP-1", name: REVIEWER_NAME, user_id: ctx.reviewer, status: "active" })).id;
    await put(tx, "public.project_sales_attendees", { project_id: ctx.projects[1], sales_rep_id: ctx.salesRep });
    // The phone's Defect List reads the photos on a fair's "Defect List" checklist item; the pictures
    // themselves go into the copy's bucket (pictures.mjs).
    for (const [i, caption] of ["Scratched table top", "Loose stitching on a cushion"].entries()) {
      const project = ctx.projects[i];
      const picture = PICTURES.filter((p) => p.co === ctx.co)[i];
      const item = await put(tx, "public.project_checklist", {
        id: picture.itemId, company_id: ctx.co, project_id: project, seq: 9, title: "Defect List (setup)", status: "pending",
      });
      await put(tx, "public.project_checklist_attachments", {
        company_id: ctx.co, item_id: item.id, r2_key: picture.key, file_name: picture.key.split("/").pop(),
        content_type: "image/png", caption, uploaded_by: ctx.colleagues[3], uploaded_at: `${addDays(ctx.today, -1)} 03:00:00`,
      });
    }
  }],

  ["sales orders, amendments, deliveries, invoices and returns", async (tx, ctx) => {
    // status, days ago, delivery due in days
    const orders = [
      ["CONFIRMED", 2, 0], ["CONFIRMED", 3, 2], ["IN_PRODUCTION", 8, 6], ["READY_TO_SHIP", 10, 1],
      ["SHIPPED", 14, -1], ["DELIVERED", 25, -12], ["DELIVERED", 32, -20], ["INVOICED", 40, -28],
      ["CONFIRMED", 1, 12], ["ON_HOLD", 18, 9],
    ];
    ctx.orders = [];
    for (const [i, [status, ago, due]] of orders.entries()) {
      const docNo = `${ctx.tag}-SO-${n(i + 1)}`;
      const customer = ctx.customers[i % ctx.customers.length];
      const [code, name, category, price, cost] = PRODUCTS[i % 6];
      // MRP counts an open order only once it has a processing date. One order asks for more than is in
      // stock, so the screen shows short items beside covered ones.
      const open = status === "CONFIRMED" || status === "IN_PRODUCTION";
      const qty = i === 1 ? 20 : 2;
      await put(tx, "scm.mfg_sales_orders", {
        company_id: ctx.co, doc_no: docNo, so_date: addDays(ctx.today, -ago), debtor_name: customer.name, customer_id: customer.id,
        status, address1: `${i + 1} Example Street`, city: "Demo Town", customer_state: "Selangor", currency: "MYR",
        ...orderMoney(category, price, cost, qty), processing_date: open ? addDays(ctx.today, -ago) : null,
        balance_sen: price * qty - 50000, paid_sen: 50000, line_count: 1, customer_delivery_date: addDays(ctx.today, due),
        salesperson_id: ctx.me, created_by: ctx.me, open_to_all: true, project_id: ctx.projects[i < 5 ? 1 : 0],
        venue: ctx.hall, created_at: `${addDays(ctx.today, -ago)}T02:00:00Z`,
      });
      const line = await put(tx, "scm.mfg_sales_order_items", {
        company_id: ctx.co, doc_no: docNo, line_no: 0, item_code: code, item_group: category.toLowerCase(), description: name,
        uom: "UNIT", qty, unit_price_sen: price, total_sen: price * qty, total_inc_sen: price * qty, balance_sen: price * qty,
        unit_cost_sen: cost, line_cost_sen: cost * qty, line_margin_sen: (price - cost) * qty, warehouse_id: ctx.warehouses[0],
        debtor_name: customer.name, line_date: addDays(ctx.today, -ago),
      });
      await put(tx, "scm.mfg_sales_order_payments", {
        company_id: ctx.co, so_doc_no: docNo, paid_at: addDays(ctx.today, -ago), method: "cash", amount_sen: 50000, is_deposit: true,
      });
      ctx.orders.push({ docNo, customer, code, name, category, price, line: line.id });
    }
    for (const [i, order] of [ctx.orders[1], ctx.orders[2]].entries()) {
      const amendment = await put(tx, "scm.so_amendments", {
        company_id: ctx.co, so_doc_no: order.docNo, amendment_no: `${order.docNo}-A1`, status: "REQUESTED",
        reason: ["Customer wants a later delivery date", "Change of fabric colour"][i], requested_by: ctx.staff[ctx.colleagues[i]],
      });
      await put(tx, "scm.so_amendment_lines", {
        company_id: ctx.co, amendment_id: amendment.id, sales_order_item_id: order.line, change_type: "QTY",
        new_item_code: order.code, new_qty: 1, new_unit_price_sen: order.price,
      });
    }
    await put(tx, "scm.so_total_changes", {
      company_id: ctx.co, so_doc_no: ctx.orders[0].docNo, before_goods_sen: 200000, after_goods_sen: 258000,
      before_total_sen: 200000, after_total_sen: 258000, source: "line_edit", changed_by: "Alex Tan",
    });
    for (const order of ctx.orders.slice(0, 3)) {
      await put(tx, "scm.mfg_so_audit_log", {
        company_id: ctx.co, so_doc_no: order.docNo, action: "UPDATE", actor_id: ctx.staff[ctx.colleagues[0]],
        actor_name_snapshot: "Alex Tan", field_changes: tx.json([{ field: "remark", from: "", to: "Call before delivery" }]), source: "web",
      });
    }

    const delivery = async (tx, doNo, order, status, day, extra = {}) => {
      const d = await put(tx, "scm.delivery_orders", {
        company_id: ctx.co, do_number: doNo, so_doc_no: order.docNo, debtor_name: order.customer.name, do_date: day,
        expected_delivery_at: day, customer_delivery_date: day, status, address1: "1 Example Street", city: "Demo Town",
        state: "Selangor", warehouse_id: ctx.warehouses[0], salesperson_id: ctx.me, created_by: ctx.me,
        local_total_sen: order.price, line_count: 1, ...extra,
      });
      const item = await put(tx, "scm.delivery_order_items", {
        company_id: ctx.co, delivery_order_id: d.id, so_item_id: order.line, line_no: 0, item_code: order.code,
        item_group: order.category.toLowerCase(), description: order.name, qty: 1, uom: "UNIT",
        unit_price_sen: order.price, line_total_sen: order.price,
      });
      return { id: d.id, itemId: item.id, doNo, order };
    };
    ctx.delivery = delivery;
    // One order per stop of the reviewer's run: a line cannot be delivered twice over.
    ctx.runOrder = async (tx, stopNo, day) => {
      const docNo = `${ctx.tag}-SO-${n(100 + stopNo)}`;
      const customer = ctx.customers[stopNo % ctx.customers.length];
      const [code, name, category, price, cost] = PRODUCTS[stopNo % 6];
      await put(tx, "scm.mfg_sales_orders", {
        company_id: ctx.co, doc_no: docNo, so_date: addDays(ctx.today, -3), debtor_name: customer.name, customer_id: customer.id,
        status: "READY_TO_SHIP", address1: `${stopNo} Example Street`, city: "Demo Town", customer_state: "Selangor", currency: "MYR",
        ...orderMoney(category, price, cost, 1), balance_sen: price, line_count: 1, customer_delivery_date: day,
        salesperson_id: ctx.me, created_by: ctx.me, open_to_all: true,
      });
      const line = await put(tx, "scm.mfg_sales_order_items", {
        company_id: ctx.co, doc_no: docNo, line_no: 0, item_code: code, item_group: category.toLowerCase(), description: name,
        uom: "UNIT", qty: 1, unit_price_sen: price, total_sen: price, total_inc_sen: price, balance_sen: price,
        warehouse_id: ctx.warehouses[0], debtor_name: customer.name,
      });
      return { docNo, customer, code, name, category, price, line: line.id };
    };
    const delivered = async (doNo, order, ago) => delivery(tx, doNo, order, "DELIVERED", addDays(ctx.today, -ago), {
      delivered_at: `${addDays(ctx.today, -ago)}T06:00:00Z`, customer_delivered_date: addDays(ctx.today, -ago),
    });
    ctx.done = [await delivered(`${ctx.tag}-DO-901`, ctx.orders[5], 12), await delivered(`${ctx.tag}-DO-902`, ctx.orders[6], 20), await delivered(`${ctx.tag}-DO-903`, ctx.orders[7], 28)];
    ctx.shipped = await delivery(tx, `${ctx.tag}-DO-904`, ctx.orders[4], "DISPATCHED", addDays(ctx.today, -1));

    for (const [i, d] of ctx.done.entries()) {
      const paid = [0, 40000, d.order.price][i];
      const inv = await put(tx, "scm.sales_invoices", {
        company_id: ctx.co, invoice_number: `${ctx.tag}-INV-${n(i + 1)}`, so_doc_no: d.order.docNo, delivery_order_id: d.id,
        debtor_name: d.order.customer.name, invoice_date: addDays(ctx.today, -10 - i), due_date: addDays(ctx.today, 20 - i),
        currency: "MYR", subtotal_sen: d.order.price, total_sen: d.order.price, paid_sen: paid,
        status: ["SENT", "PARTIALLY_PAID", "PAID"][i], created_by: ctx.me,
      });
      await put(tx, "scm.sales_invoice_items", {
        company_id: ctx.co, sales_invoice_id: inv.id, so_item_id: d.order.line, do_item_id: d.itemId, line_no: 0,
        item_code: d.order.code, description: d.order.name, qty: 1, unit_price_sen: d.order.price, line_total_sen: d.order.price,
      });
      if (paid) {
        await put(tx, "scm.sales_invoice_payments", {
          company_id: ctx.co, sales_invoice_id: inv.id, paid_at: addDays(ctx.today, -5), method: "cash", amount_sen: paid,
        });
      }
    }
    const back = ctx.done[2];
    const dr = await put(tx, "scm.delivery_returns", {
      company_id: ctx.co, return_number: `${ctx.tag}-DR-001`, delivery_order_id: back.id, debtor_name: back.order.customer.name,
      return_date: addDays(ctx.today, -8), reason: "Wrong colour delivered", status: "PENDING", created_by: ctx.me,
      local_total_sen: back.order.price, refund_sen: back.order.price, line_count: 1,
    });
    await put(tx, "scm.delivery_return_items", {
      company_id: ctx.co, delivery_return_id: dr.id, do_item_id: back.itemId, item_code: back.order.code,
      description: back.order.name, qty_returned: 1, unit_price_sen: back.order.price,
      line_total_sen: back.order.price, refund_sen: back.order.price,
    });
  }],

  ["requests waiting for a decision", async (tx, ctx) => {
    for (const i of range(3)) {
      await put(tx, "scm.acc_payment_requests", {
        company_id: ctx.co, request_no: `${ctx.tag}-PAY-${n(i)}`, requested_by: ctx.colleagues[0], requested_by_name: "Alex Tan",
        payee_name: "Demo Exhibition Organiser", amount_sen: 150000 * i, due_date: addDays(ctx.today, 3 + i),
        purpose: "Booth rental deposit", project_id: ctx.projects[2], status: "SUBMITTED",
      });
      const request = await put(tx, "scm.product_requests", {
        company_id: ctx.co, request_no: `${ctx.tag}-PR-${n(i)}`, request_type: i === 2 ? "REPACK" : "NEW_PRODUCT",
        application: "SHOWROOM", requested_by: ctx.colleagues[1], requested_by_name: "Bina Rao",
        special_remarks: "Sample for the showroom floor", expected_delivery_date: addDays(ctx.today, 20 + i), status: "REQUESTED",
        supplier_id: ctx.suppliers[0],
      });
      await put(tx, "scm.product_request_lines", {
        company_id: ctx.co, request_id: request.id, line_no: 1, proposed_model_name: `Demo display piece ${i}`,
        category: "ACCESSORY", qty: i, unit_price_sen: 29900,
      });
    }
  }],

  ["purchasing", async (tx, ctx) => {
    ctx.pos = [];
    const made = { created_by: ctx.me, currency: "MYR", company_id: ctx.co };
    for (const [i, [status, ago, due]] of [
      ["SUBMITTED", 20, -5], ["SUBMITTED", 6, 8], ["PARTIALLY_RECEIVED", 14, 3], ["RECEIVED", 30, -15], ["DRAFT", 1, 21],
    ].entries()) {
      const [code, name, , , cost] = PRODUCTS[i];
      const po = await put(tx, "scm.purchase_orders", {
        ...made, po_number: `${ctx.tag}-PO-${n(i + 1)}`, supplier_id: ctx.suppliers[i % 3], status, po_date: addDays(ctx.today, -ago),
        expected_at: addDays(ctx.today, due), purchase_location_id: ctx.warehouses[0], subtotal_sen: cost * 10, total_sen: cost * 10,
      });
      const item = await put(tx, "scm.purchase_order_items", {
        company_id: ctx.co, purchase_order_id: po.id, material_kind: "mfg_product", item_code: code, material_name: name,
        qty: 10, unit_price_sen: cost, line_total_sen: cost * 10, received_qty: status === "RECEIVED" ? 10 : status === "PARTIALLY_RECEIVED" ? 4 : 0,
        warehouse_id: ctx.warehouses[0], delivery_date: addDays(ctx.today, due),
      });
      ctx.pos.push({ id: po.id, number: po.po_number, supplier: ctx.suppliers[i % 3], item: item.id, code, name, cost });
    }
    for (const i of [0, 1]) {
      const amendment = await put(tx, "scm.po_amendments", {
        company_id: ctx.co, po_id: ctx.pos[i].id, po_number: ctx.pos[i].number, amendment_no: `${ctx.pos[i].number}-A1`,
        status: "REQUESTED", reason: "Supplier proposes a new delivery date", requested_by: ctx.staff[ctx.colleagues[5]],
      });
      await put(tx, "scm.po_amendment_lines", {
        company_id: ctx.co, amendment_id: amendment.id, purchase_order_item_id: ctx.pos[i].item, change_type: "QTY",
        new_item_code: ctx.pos[i].code, new_material_name: ctx.pos[i].name, new_qty: 8, new_unit_price_sen: ctx.pos[i].cost,
      });
    }
    const grns = [];
    for (const [i, [po, qty]] of [[ctx.pos[3], 10], [ctx.pos[2], 4], [ctx.pos[0], 2]].entries()) {
      const grn = await put(tx, "scm.grns", {
        ...made, grn_number: `${ctx.tag}-GRN-${n(i + 1)}`, purchase_order_id: po.id, supplier_id: po.supplier,
        received_at: addDays(ctx.today, -9 + i), status: "POSTED", posted_at: `${addDays(ctx.today, -9 + i)}T04:00:00Z`,
        subtotal_sen: po.cost * qty, total_sen: po.cost * qty,
      });
      const item = await put(tx, "scm.grn_items", {
        company_id: ctx.co, grn_id: grn.id, purchase_order_item_id: po.item, material_kind: "mfg_product", item_code: po.code,
        material_name: po.name, qty_received: qty, qty_accepted: qty, unit_price_sen: po.cost, line_total_sen: po.cost * qty,
      });
      grns.push({ id: grn.id, item: item.id, po, qty });
    }
    for (const [i, g] of grns.slice(0, 2).entries()) {
      const bill = await put(tx, "scm.purchase_invoices", {
        ...made, invoice_number: `${ctx.tag}-BILL-${n(i + 1)}`, supplier_invoice_ref: `SUP-${n(i + 1)}`, supplier_id: g.po.supplier,
        purchase_order_id: g.po.id, grn_id: g.id, invoice_date: addDays(ctx.today, -6), due_date: addDays(ctx.today, 24),
        subtotal_sen: g.po.cost * g.qty, total_sen: g.po.cost * g.qty, status: "POSTED",
      });
      await put(tx, "scm.purchase_invoice_items", {
        company_id: ctx.co, purchase_invoice_id: bill.id, grn_item_id: g.item, material_kind: "mfg_product",
        item_code: g.po.code, material_name: g.po.name, qty: g.qty, unit_price_sen: g.po.cost, line_total_sen: g.po.cost * g.qty,
      });
    }
    const pr = await put(tx, "scm.purchase_returns", {
      company_id: ctx.co, created_by: ctx.me, return_number: `${ctx.tag}-PRT-001`, purchase_order_id: grns[2].po.id, grn_id: grns[2].id,
      supplier_id: grns[2].po.supplier, return_date: addDays(ctx.today, -4), reason: "Damaged on arrival", status: "POSTED",
      refund_sen: grns[2].po.cost,
    });
    await put(tx, "scm.purchase_return_items", {
      company_id: ctx.co, purchase_return_id: pr.id, grn_item_id: grns[2].item, material_kind: "mfg_product",
      item_code: grns[2].po.code, material_name: grns[2].po.name, qty_returned: 1, unit_price_sen: grns[2].po.cost, line_refund_sen: grns[2].po.cost,
    });
  }],

  ["consignment", async (tx, ctx) => {
    const c = ctx.customers[0];
    const [code, name, category, price, cost] = PRODUCTS[2];
    const yesterday = addDays(ctx.today, -5);
    await put(tx, "scm.consignment_sales_orders", {
      company_id: ctx.co, doc_no: `${ctx.tag}-CSO-001`, so_date: yesterday, debtor_name: c.name, status: "CONFIRMED",
      local_total_sen: price, line_count: 1, salesperson_id: ctx.me, created_by: ctx.me, currency: "MYR",
    });
    const ordered = await put(tx, "scm.consignment_sales_order_items", {
      company_id: ctx.co, doc_no: `${ctx.tag}-CSO-001`, item_code: code, item_group: category.toLowerCase(), description: name,
      qty: 1, unit_price_sen: price, total_sen: price,
    });
    const note = await put(tx, "scm.consignment_delivery_orders", {
      company_id: ctx.co, do_number: `${ctx.tag}-CN-001`, consignment_so_doc_no: `${ctx.tag}-CSO-001`, debtor_name: c.name, do_date: yesterday,
      status: "DISPATCHED", warehouse_id: ctx.warehouses[0], salesperson_id: ctx.me, created_by: ctx.me, local_total_sen: price, line_count: 1,
    });
    const sent = await put(tx, "scm.consignment_delivery_order_items", {
      company_id: ctx.co, consignment_delivery_order_id: note.id, consignment_so_item_id: ordered.id, item_code: code,
      item_group: category.toLowerCase(), description: name, qty: 1, unit_price_sen: price, line_total_sen: price,
    });
    const returned = await put(tx, "scm.consignment_delivery_returns", {
      company_id: ctx.co, return_number: `${ctx.tag}-CR-001`, consignment_do_id: note.id, debtor_name: c.name,
      return_date: addDays(ctx.today, -2), reason: "Display period ended", status: "PENDING", salesperson_id: ctx.me,
      warehouse_id: ctx.warehouses[0], created_by: ctx.me, local_total_sen: price, line_count: 1,
    });
    await put(tx, "scm.consignment_delivery_return_items", {
      company_id: ctx.co, consignment_delivery_return_id: returned.id, consignment_do_item_id: sent.id, item_code: code,
      item_group: category.toLowerCase(), description: name, qty_returned: 1, unit_price_sen: price, line_total_sen: price,
    });
    const material = { company_id: ctx.co, material_kind: "mfg_product", item_code: code, material_name: name, unit_price_sen: cost };
    const buy = { company_id: ctx.co, supplier_id: ctx.suppliers[2], created_by: ctx.me, currency: "MYR" };
    const order = await put(tx, "scm.purchase_consignment_orders", {
      ...buy, pc_number: `${ctx.tag}-PCO-001`, status: "SUBMITTED", po_date: yesterday, expected_at: addDays(ctx.today, 7),
      purchase_location_id: ctx.warehouses[0], subtotal_sen: cost, total_sen: cost,
    });
    const bought = await put(tx, "scm.purchase_consignment_order_items", {
      ...material, purchase_consignment_order_id: order.id, qty: 1, line_total_sen: cost, received_qty: 1,
    });
    const receive = await put(tx, "scm.purchase_consignment_receives", {
      ...buy, receive_number: `${ctx.tag}-PCR-001`, purchase_consignment_order_id: order.id, pc_order_no: `${ctx.tag}-PCO-001`,
      received_at: addDays(ctx.today, -3), status: "POSTED", warehouse_id: ctx.warehouses[0], subtotal_sen: cost, total_sen: cost,
    });
    const received = await put(tx, "scm.purchase_consignment_receive_items", {
      ...material, pc_receive_id: receive.id, pc_order_item_id: bought.id, qty_received: 1, qty_accepted: 1, line_total_sen: cost,
    });
    const sentBack = await put(tx, "scm.purchase_consignment_returns", {
      company_id: ctx.co, supplier_id: ctx.suppliers[2], created_by: ctx.me, return_number: `${ctx.tag}-PCRT-001`,
      pc_order_id: order.id, pc_receive_id: receive.id, return_date: addDays(ctx.today, -1), reason: "Unsold display piece", status: "POSTED",
      refund_sen: cost,
    });
    await put(tx, "scm.purchase_consignment_return_items", {
      ...material, purchase_consignment_return_id: sentBack.id, pc_receive_item_id: received.id, qty_returned: 1, line_refund_sen: cost,
    });
  }],

  ["lorries, trips and delivery problems", async (tx, ctx) => {
    await put(tx, "scm.delivery_planning_regions", { company_id: ctx.co, code: `${ctx.tag}-C`, name: "Demo Central", sort_order: 1, active: true });
    await put(tx, "scm.delivery_planning_regions", { company_id: ctx.co, code: `${ctx.tag}-N`, name: "Demo North", sort_order: 2, active: true });
    const lorries = [];
    for (const [i, plate] of LORRY_NUMBERS.map((number) => `${ctx.tag} ${number}`).entries()) {
      lorries.push((await put(tx, "scm.lorries", {
        company_id: ctx.co, plate, type: i ? "VAN" : "LORRY_17FT", is_internal: true, active: true,
        warehouse_id: ctx.warehouses[0], road_tax_expiry: addDays(ctx.today, 120), insurance_expiry: addDays(ctx.today, 150),
      })).id);
    }
    // One driver and one helper record per person, whichever company it is in, and a driver's page lists
    // their stops in every company: the second company's runs belong to a driver with no login.
    const [own] = await tx`SELECT id FROM scm.drivers WHERE user_id = ${ctx.reviewer}`;
    const driverName = own ? "Omar Halim" : REVIEWER_NAME;
    const { id: driverId } = await put(tx, "scm.drivers", {
      company_id: ctx.co, user_id: own ? null : ctx.reviewer, driver_code: `${ctx.tag}-DRV-1`, name: driverName, phone: "", in_house: true, active: true,
    });
    const [helping] = await tx`SELECT id FROM scm.helpers WHERE user_id = ${ctx.colleagues[3]}`;
    const helper = await put(tx, "scm.helpers", {
      company_id: ctx.co, helper_code: `${ctx.tag}-HLP-1`, name: "Devi Kumar", in_house: true, active: true, user_id: helping ? null : ctx.colleagues[3],
    });
    const helperId = helping?.id ?? helper.id;
    for (const [i, lorry] of lorries.entries()) {
      await put(tx, "scm.lorry_mileage_readings", {
        company_id: ctx.co, lorry_id: lorry, reading_date: addDays(ctx.today, -7), odometer_km: 41000 + i * 900, source: "MANUAL",
      });
      await put(tx, "scm.lorry_mileage_readings", {
        company_id: ctx.co, lorry_id: lorry, reading_date: addDays(ctx.today, -1), odometer_km: 41480 + i * 900, source: "MANUAL",
      });
    }
    // The reviewer's run: three open stops today, two on each of the days that follow.
    let stopNo = 0;
    for (let ahead = 0; ahead < ctx.driverDays; ahead += 1) {
      const day = addDays(ctx.today, ahead);
      const trip = await put(tx, "scm.trips", {
        company_id: ctx.co, trip_no: `${ctx.tag}-TRIP-${n(ahead + 1)}`, trip_date: day, driver_id: driverId, lorry_id: lorries[0],
        helper_1_id: helperId, warehouse_id: ctx.warehouses[0], trip_type: "DELIVERY", status: ahead ? "PLANNED" : "IN_PROGRESS",
      });
      for (const seq of ahead ? [1, 2] : [1, 2, 3]) {
        stopNo += 1;
        const order = await ctx.runOrder(tx, stopNo, day);
        const d = await ctx.delivery(tx, `${ctx.tag}-DO-${n(stopNo)}`, order, "LOADED", day, { driver_id: driverId, driver_name: driverName });
        await put(tx, "scm.delivery_order_crew", {
          company_id: ctx.co, do_id: d.id, driver_1_id: driverId, driver_1_name: driverName,
          helper_1_id: helperId, lorry_id: lorries[0], lorry_plate: `${ctx.tag} ${LORRY_NUMBERS[0]}`,
        });
        await put(tx, "scm.trip_stops", {
          company_id: ctx.co, trip_id: trip.id, stop_no: seq, stop_type: "DELIVERY", do_id: d.id,
          customer_name: order.customer.name, address: `${seq} Example Street, Demo Town`,
        });
      }
      await put(tx, "scm.lorry_day_routes", {
        company_id: ctx.co, lorry_id: lorries[0], route_date: day, stop_key: `${ctx.tag}-${ahead}`, stop_count: ahead ? 2 : 3,
        distance_m: 24000, duration_s: 3600,
      });
    }
    const problem = (d, extra) => put(tx, "scm.delivery_issues", {
      company_id: ctx.co, delivery_order_id: d.id, do_number: d.doNo, so_doc_no: d.order.docNo, kinds: tx.json(["damaged"]),
      note: "Corner of the packaging torn", reported_by: ctx.colleagues[2], reported_at: `${addDays(ctx.today, -2)}T05:00:00Z`, ...extra,
    });
    await problem(ctx.shipped, {});
    await problem(ctx.done[0], {});
    await problem(ctx.done[1], {
      resolution: "counted", resolved_at: `${addDays(ctx.today, -1)}T03:00:00Z`, resolved_by: ctx.colleagues[0], resolution_note: "Customer accepted",
    });
  }],

  ["service cases", async (tx, ctx) => {
    for (const [i, [stage, status, complaint]] of [
      ["pending_review", "Open", "Sofa leg is loose"], ["under_verification", "In Progress", "Mattress edge sags"],
      ["pending_delivery_service", "In Progress", "Replacement drawer runner"], ["completed", "Closed", "Fabric mark cleaned"],
    ].entries()) {
      const order = ctx.orders[5 + (i % 3)];
      const made = await put(tx, "public.assr_cases", {
        company_id: ctx.co, assr_no: `${ctx.tag}-ASSR-${n(i + 1)}`, doc_no: order.docNo, status, stage, priority: "normal",
        complained_date: addDays(ctx.today, -9 + i), customer_name: order.customer.name, complaint_issue: complaint,
        item_code: order.code, created_by: ctx.reviewer, assigned_to: ctx.reviewer,
      });
      await put(tx, "public.assr_activity", { assr_id: made.id, action: "created", user_id: ctx.colleagues[0], note: "Case opened" });
    }
  }],

  ["AI approvals waiting for the reviewer", async (tx, ctx) => {
    // Approve runs a change only for a connection that is still on, with the module's switches on. The
    // connection's keys are random and kept nowhere, so nothing can sign in with it, and the copy
    // answers no AI app at all. Approving saves the new price or rental, inside the copy; nothing is sent.
    const later = `${addDays(ctx.today, 60)}T00:00:00.000Z`;
    if (ctx.first) {
      await put(tx, "public.mcp_oauth_clients", {
        client_id: "demo-assistant", client_name: "Demo assistant", redirect_uris: "[]", created_at: `${ctx.today}T00:00:00.000Z`,
      });
      await put(tx, "public.mcp_tokens", {
        id: "demo-connection", user_id: ctx.reviewer, client_id: "demo-assistant", access_hash: randomBytes(32).toString("hex"),
        access_expires_at: `${addDays(ctx.today, -1)}T00:00:00.000Z`, refresh_hash: randomBytes(32).toString("hex"),
        refresh_expires_at: later, created_at: `${ctx.today}T00:00:00.000Z`,
      });
      for (const key of ["mcp_actions_enabled", ...["products", "projects"].flatMap((m) => [`mcp_module_${m}_enabled`, `mcp_module_${m}_high_enabled`])]) {
        await tx`INSERT INTO public.app_settings (key, value, updated_at) VALUES (${key}, 'true', ${`${ctx.today}T00:00:00.000Z`})
          ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
      }
    }
    const [{ code: company }] = await tx`SELECT code FROM public.companies WHERE id = ${ctx.co}`;
    const changes = [];
    // Two products no other seeded record sells, so nothing else moves them before the Approve.
    for (const [code, name, , price] of PRODUCTS.filter(([c]) => c === "DEMO-OTTO" || c === "DEMO-HEAD")) {
      const id = `${ctx.tag}-${code}`.toLowerCase();
      const [{ stamp }] = await tx`SELECT to_jsonb(updated_at)::text AS stamp FROM scm.mfg_products WHERE id = ${id}`;
      changes.push(proposedChange({
        company, path: `/api/scm/mfg-products/${id}`, beforePath: `/api/scm/mfg-products/${id}`, routeKey: "PATCH /api/scm/mfg-products/:id",
        module: "products", field: "sellPriceSen", from: price, to: price - 4000, stamp, risk: "money (sellPriceSen)",
        headline: `Change the prices or notes of product ${code} (${name})`, expiresAt: Date.parse(later),
      }));
    }
    const fair = ctx.projects[2];
    await put(tx, "public.project_finance", { project_id: fair, rental: 12000, updated_at: `${addDays(ctx.today, -1)} 02:00:00`, updated_by: ctx.reviewer });
    const [project] = await tx`SELECT code, name, coalesce(to_jsonb(updated_at)::text, 'null') AS stamp FROM public.projects WHERE id = ${fair}`;
    changes.push(proposedChange({
      company, path: `/api/projects/${fair}/finance`, beforePath: `/api/projects/${fair}`, routeKey: "PATCH /api/projects/:id/finance",
      module: "projects", field: "rental", from: 12000, to: 10500, stamp: project.stamp, risk: "money: rates, pay, fees, charges, finance or KPI pay",
      headline: `Change the finance figures of event ${project.code} (${project.name})`, expiresAt: Date.parse(later),
    }));
    for (const [i, payload] of changes.entries()) {
      await put(tx, "public.mcp_pending_actions", {
        id: approvalId(ctx.tag, i + 1), token_id: "demo-connection", user_id: ctx.reviewer, kind: "route",
        summary: `${payload.method} ${payload.path}`, payload_json: JSON.stringify(payload), expires_at: later, outcome: "awaiting_approval",
      });
    }
  }],

  ["stock, racks and stock documents", async (tx, ctx) => {
    const move = (warehouse, [code, name, , , cost], qty, extra = {}) => put(tx, "scm.inventory_movements", {
      company_id: ctx.co, movement_type: "IN", warehouse_id: warehouse, item_code: code, product_name: name, qty,
      unit_cost_sen: cost, total_cost_sen: cost * qty, source_doc_type: "OPENING", source_doc_no: `${ctx.tag}-OPENING`,
      movement_date: addDays(ctx.today, -45), ...extra,
    });
    for (const [i, product] of PRODUCTS.entries()) await move(ctx.warehouses[i % 2], product, 12);
    const rack = await put(tx, "scm.warehouse_racks", { company_id: ctx.co, warehouse_id: ctx.warehouses[0], rack: "A-01", status: "OCCUPIED" });
    await put(tx, "scm.warehouse_racks", { company_id: ctx.co, warehouse_id: ctx.warehouses[1], rack: "B-01", status: "EMPTY" });
    for (const [code, name] of [PRODUCTS[0], PRODUCTS[2]]) {
      await put(tx, "scm.warehouse_rack_items", { company_id: ctx.co, rack_id: rack.id, item_code: code, product_name: name, qty: 3, stocked_in_date: addDays(ctx.today, -20) });
    }
    const transfer = await put(tx, "scm.stock_transfers", {
      company_id: ctx.co, transfer_no: `${ctx.tag}-ST-001`, status: "POSTED", from_warehouse_id: ctx.warehouses[0], to_warehouse_id: ctx.warehouses[1],
      transfer_date: addDays(ctx.today, -6), posted_at: `${addDays(ctx.today, -6)}T03:00:00Z`, created_by: ctx.me,
    });
    await put(tx, "scm.stock_transfer_lines", { company_id: ctx.co, stock_transfer_id: transfer.id, item_code: PRODUCTS[6][0], product_name: PRODUCTS[6][1], qty: 2 });
    for (const i of [1, 2]) {
      const take = await put(tx, "scm.stock_takes", {
        company_id: ctx.co, take_no: `${ctx.tag}-TAKE-${n(i)}`, status: "OPEN", warehouse_id: ctx.warehouses[i - 1], scope_type: "ALL",
        take_date: addDays(ctx.today, -1), created_by: ctx.me,
      });
      for (const [code, name] of [PRODUCTS[i - 1], PRODUCTS[i + 1]]) {
        await put(tx, "scm.stock_take_lines", { company_id: ctx.co, stock_take_id: take.id, item_code: code, product_name: name, system_qty: 12 });
      }
    }
    const adjustment = await put(tx, "scm.stock_adjustments", {
      company_id: ctx.co, adjustment_no: `${ctx.tag}-ADJ-001`, warehouse_id: ctx.warehouses[0], status: "POSTED", notes: "Two display pieces found", created_by: ctx.me,
    });
    for (const [i, product] of [PRODUCTS[1], PRODUCTS[4]].entries()) {
      const [code, name] = product;
      await move(ctx.warehouses[0], product, 1, {
        movement_type: "ADJUSTMENT", source_doc_type: "ADJUSTMENT", source_doc_id: adjustment.id,
        source_doc_no: `${ctx.tag}-ADJ-001`, movement_date: addDays(ctx.today, -5),
      });
      await put(tx, "scm.stock_adjustment_lines", {
        company_id: ctx.co, stock_adjustment_id: adjustment.id, line_no: i + 1, item_code: code, product_name: name,
        qty: 1, unit_cost_sen: product[4], reason_code: "FOUND",
      });
      await put(tx, "scm.dead_stock_tags", {
        company_id: ctx.co, ds_no: `${ctx.tag}-DS-${n(i + 1)}`, item_code: code, product_name: name, warehouse_id: ctx.warehouses[0],
        source_doc_type: "ADJUSTMENT", source_doc_id: adjustment.id, source_doc_no: `${ctx.tag}-ADJ-001`, status: "ACTIVE", condition: "GOOD", created_by: ctx.me,
      });
    }
  }],

  ["sync, feed, mail and announcements", async (tx, ctx) => {
    for (const [i, status] of ["sent", "sent", "pending", "failed"].entries()) {
      await put(tx, "scm.autocount_outbox", {
        company_id: ctx.co, op: "create_so", doc_type: "SO", doc_no: ctx.orders[i].docNo, payload: tx.json({ demo: true }), status,
        attempts: status === "failed" ? 3 : 1, last_error: status === "failed" ? "Sample failure: customer code not found" : null,
      });
    }
    // The order triggers have queued one feed row per order; settle a few so the screen shows each state.
    for (const [i, status] of ["sent", "sent", "failed"].entries()) {
      await tx`UPDATE scm.venture_portal_outbox SET status = ${status} WHERE doc_no = ${ctx.orders[i].docNo}`;
    }
    const box = await put(tx, "public.email_addresses", {
      id: `${ctx.tag}-enquiries`.toLowerCase(), company_id: ctx.co, address: ctx.mailbox, label: "Demo enquiries", assigned_user_id: ctx.reviewer, active: 1,
    });
    await put(tx, "public.email_address_access", { id: `${ctx.tag}-access`.toLowerCase(), company_id: ctx.co, address_id: box.id, user_id: ctx.reviewer });
    for (const [i, subject] of ["Delivery time for my order", "Do you have this in grey", "Invoice copy please"].entries()) {
      const at = `${addDays(ctx.today, -1 - i)} 03:00:00`;
      const from = `customer${i + 1}@example.invalid`;
      const thread = await put(tx, "public.email_threads", {
        id: `${ctx.tag}-enquiry-${i + 1}`.toLowerCase(), company_id: ctx.co, mailbox_address: box.address, subject, counterparty_email: from, counterparty_name: CUSTOMERS[i],
        status: "open", last_message_at: at, last_inbound_at: at, last_direction: "inbound", last_snippet: subject, message_count: 1, unread: 1,
      });
      await put(tx, "public.email_messages", {
        id: `${ctx.tag}-enquiry-message-${i + 1}`.toLowerCase(), company_id: ctx.co, thread_id: thread.id, direction: "inbound", from_address: from, from_name: CUSTOMERS[i],
        to_addresses: box.address, subject, text_body: `Hello, ${subject.toLowerCase()}. Thank you.`, received_at: at,
      });
    }
    for (const [title, body, category] of [
      ["Welcome to the demo", "Everything in this copy is invented.", "GENERAL"],
      ["Stock count this week", "Please count the central warehouse.", "SOP"],
      ["Lorry loading bay", "Bay 2 is closed for repair.", "WARNING"],
    ]) {
      await put(tx, "public.announcements", {
        id: `${ctx.tag}-announcement-${category}`.toLowerCase(),
        company_id: ctx.co, title, body, category, target_type: "ALL_USERS", is_active: 1, created_by: ctx.colleagues[0],
      });
    }
  }],
];

/** What each phone menu row's screen reads, as counts that must not be empty.
 *  `$1` is the demo company. A row whose screen is answered by a service
 *  outside this database says so instead. */
const count = (table, where = "") => `SELECT count(*)::int AS n FROM ${table} WHERE ${where || "true"}`;
const mine = (table, where = "") => `${count(table, where)} AND company_id = $1`;
export const MENU_CHECKS = {
  "/hr/punch": [count("public.hr_attendance"), count("public.hr_leave_requests"), count("public.hr_payslips"), count("public.hr_ot_claims"), count("public.hr_punch_corrections")],
  "/scm/sales-orders": [mine("scm.mfg_sales_orders"), mine("scm.mfg_sales_order_items")],
  "/scm/amendments": [mine("scm.so_amendments", "status::text = 'REQUESTED'")],
  "/scm/sales-orders/maintenance": [mine("scm.so_dropdown_options")],
  "/scm/delivery-orders": [mine("scm.delivery_orders")],
  "/scm/sales-invoices": [mine("scm.sales_invoices"), mine("scm.sales_invoice_payments")],
  "/scm/delivery-returns": [mine("scm.delivery_returns")],
  "/scm/accounting": [mine("scm.accounts")],
  "/reports/fair-report": [mine("scm.mfg_sales_orders", "project_id IS NOT NULL"), mine("public.projects")],
  "/scm/payment-requests": [mine("scm.acc_payment_requests", "status = 'SUBMITTED'")],
  "/scm/product-requests": [mine("scm.product_requests", "status = 'REQUESTED'")],
  "/projects": [mine("public.projects"), mine("public.project_checklist")],
  "/projects?view=defects": [count(
    "public.project_checklist_attachments a JOIN public.project_checklist i ON i.id = a.item_id JOIN public.projects p ON p.id = i.project_id",
    "a.archived_at IS NULL AND p.archived_at IS NULL AND (i.title LIKE 'Defect List%' OR i.title LIKE 'Defect Item%')",
  )],
  "/assr": [mine("public.assr_cases", "archived_at IS NULL")],
  "/scm/procurement-overview": [mine("scm.purchase_orders")],
  "/scm/mrp": [
    mine("scm.mfg_sales_orders", "processing_date IS NOT NULL AND status::text IN ('CONFIRMED', 'IN_PRODUCTION')"),
    mine("scm.mfg_products"), count("scm.inventory_balances"),
  ],
  "/scm/purchase-orders": [mine("scm.purchase_orders")],
  "/scm/po-amendments": [mine("scm.po_amendments", "status::text = 'REQUESTED'")],
  "/scm/grns": [mine("scm.grns")],
  "/scm/purchase-invoices": [mine("scm.purchase_invoices")],
  "/scm/purchase-returns": [mine("scm.purchase_returns")],
  "/scm/products": [mine("scm.mfg_products")],
  "/scm/suppliers": [mine("scm.suppliers")],
  "/scm/consignment-orders": [mine("scm.consignment_sales_orders")],
  "/scm/consignment-notes": [mine("scm.consignment_delivery_orders")],
  "/scm/consignment-returns": [mine("scm.consignment_delivery_returns")],
  "/scm/purchase-consignment-orders": [mine("scm.purchase_consignment_orders")],
  "/scm/purchase-consignment-receives": [mine("scm.purchase_consignment_receives")],
  "/scm/purchase-consignment-returns": [mine("scm.purchase_consignment_returns")],
  "/scm/logistic-overview": [mine("scm.trips"), mine("scm.lorries")],
  "/scm/fleet-day": [mine("scm.lorry_day_routes"), mine("scm.trips", "status::text = 'PLANNED'")],
  "/scm/delivery-planning": [mine("scm.delivery_orders", "status::text = 'LOADED'")],
  "/scm/delivery-planning-driver": [mine("scm.delivery_order_crew"), mine("scm.trip_stops")],
  "/scm/courier-shipment": { outside: "the TMS answers this screen, not this database, and the review copy has no TMS" },
  "/scm/awb-scan": { outside: "the TMS answers this screen, not this database, and the review copy has no TMS" },
  "/scm/driver-problems": [mine("scm.delivery_issues", "resolved_at IS NULL"), mine("scm.delivery_issues", "resolved_at IS NOT NULL")],
  "/scm/fleet": [mine("scm.lorries", "active")],
  "/scm/drivers": [mine("scm.drivers", "active")],
  "/scm/helpers": [mine("scm.helpers", "active")],
  "/scm/delivery-planning-regions": [mine("scm.delivery_planning_regions")],
  "/fleet-health": [mine("scm.lorry_mileage_readings")],
  "/scm/warehouses": [mine("scm.warehouses")],
  "/scm/warehouses/racks": [mine("scm.warehouse_racks"), mine("scm.warehouse_rack_items")],
  "/scm/inventory": [mine("scm.inventory_lots"), count("scm.inventory_balances")],
  "/scm/dead-stock": [mine("scm.dead_stock_tags", "status = 'ACTIVE'")],
  "/scm/stock-transfers": [mine("scm.stock_transfers")],
  "/scm/stock-takes": [mine("scm.stock_takes", "status = 'OPEN'")],
  "/scm/stock-adjustments": [mine("scm.stock_adjustments"), mine("scm.inventory_movements", "movement_type::text = 'ADJUSTMENT'")],
  "/autocount-sync": [mine("scm.autocount_outbox")],
  "/venture-portal-feed": [count("scm.venture_portal_outbox")],
  "/change-log": [mine("scm.mfg_so_audit_log", "created_at > now() - interval '7 days'")],
  "/activity-inbox": [count("public.project_activity")],
  "/mail-center": [mine("public.email_threads"), mine("public.email_messages")],
  "/announcements": [mine("public.announcements", "is_active = 1")],
  "/it-support": { standIn: true, outside: "the IT desk answers this screen, not this database; the review Worker stands in for it" },
  "/meetings": { standIn: true, outside: "the IT desk answers this screen, not this database; the review Worker stands in for it" },
  "/ai-connector": [count(
    "public.mcp_pending_actions a JOIN public.mcp_tokens t ON t.id = a.token_id AND t.user_id = a.user_id",
    // The phone's list: approvalHistory in src/services/mcp-approvals.ts, waiting ones, for this company.
    `a.used_at IS NULL AND a.expires_at > now() AND a.outcome = 'awaiting_approval' AND t.revoked_at IS NULL
      AND a.created_at > now() - interval '30 days' AND a.kind IN ('route', 'email', 'mail_reply')
      AND (a.kind <> 'route' OR a.payload_json::jsonb ->> 'tier' = 'high')
      AND a.payload_json::jsonb ->> 'company' = (SELECT code FROM public.companies WHERE id = $1)`,
  )],
  "/team?tab=reports": [mine("public.content_reports", "handled_at IS NULL")],
  "/team?tab=directory": [count("public.users", "status = 'active'")],
  "/team?tab=departments2": [count("public.departments")],
  "/roles": [count("public.roles")],
  "/titles": [count("public.positions")],
};

/** Lists a required form field is picked from. */
export const REFERENCE_CHECKS = {
  "Profile, My Team": count("public.users", "manager_id IS NOT NULL AND status = 'active'"),
  "New Sales Order state, city and postcode": count("scm.my_localities"),
  "New Project brand": "SELECT count(*)::int AS n FROM public.project_brands WHERE active = 1 AND company_id = $1",
  "New Project venue with a state": "SELECT count(*)::int AS n FROM public.project_venues WHERE state IS NOT NULL AND company_id = $1",
  "New Project event type": count("public.project_event_types", "active = 1"),
  "New Sales Order fair": "SELECT count(*)::int AS n FROM public.projects WHERE organizer IS NOT NULL AND brand IS NOT NULL AND start_date <= to_char(now() + interval '8 hours', 'YYYY-MM-DD') AND end_date >= to_char(now() + interval '8 hours', 'YYYY-MM-DD') AND company_id = $1",
  "product categories": count("scm.acc_item_groups", "is_active"),
  "currencies": count("scm.currencies", "is_active"),
  "delivery fee settings": count("scm.delivery_fee_config"),
};

/** The paths of every phone menu and Profile row, read off MobileApp.tsx. */
export function phoneMenuPaths(mobileAppSource) {
  // The last one is the Profile screen's own list, which adds a row in place.
  return [["export const MOBILE_MENU_GROUPS", "\n];"], ["export const PROFILE_ORG_ITEMS", "\n];"], ["orgItems=", "onOpenOrg="]].flatMap(([from, to]) => {
    const at = mobileAppSource.search(new RegExp(`${from}(?!\\w)`));
    const end = mobileAppSource.indexOf(to, at);
    if (at < 0 || end < 0) throw new Error(`${from} is not in MobileApp.tsx any more`);
    const body = mobileAppSource.slice(at, end).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    return [...body.matchAll(/\bto:\s*"([^"]+)"/g)].map((m) => m[1]);
  });
}

/**
 * Runs every section inside the caller's transaction, each behind its own
 * savepoint, so one run names every part the schema refused.
 * @returns the parts that failed, in words that hold no row values.
 */
export async function runSeed(tx, { reviewerEmail, passwordHash, today = mytToday() }) {
  const ctx = { reviewerEmail: reviewerEmail.trim().toLowerCase(), passwordHash, today };
  const failed = [];
  for (const company of COMPANIES) {
    Object.assign(ctx, company, { first: company === COMPANIES[0] });
    for (const [name, section, once] of SECTIONS) {
      if (once && !ctx.first) continue;
      try {
        await tx.savepoint((sp) => section(sp, ctx));
      } catch (e) {
        const where = [e.code, e.table_name, e.column_name, e.constraint_name].filter(Boolean).join(" ");
        // A server message can quote the value it refused; its quoted parts stay out of the log.
        const why = e.code ? String(e.message).replace(/:\s.*$/s, "") : String(e.message);
        failed.push(`${name} (company ${ctx.co}): ${where} ${why}`.replace(/\s+/g, " "));
      }
    }
  }
  return failed;
}

/** The menu rows whose screen would be empty in either demo company, as `path: query`. */
export async function emptyScreens(sql) {
  const empty = [];
  for (const { co } of COMPANIES) empty.push(...await emptyScreensOf(sql, co));
  return empty;
}

async function emptyScreensOf(sql, companyId) {
  const empty = [];
  for (const [path, checks] of Object.entries(MENU_CHECKS)) {
    if (!Array.isArray(checks)) continue;
    for (const check of checks) {
      const [row] = await sql.unsafe(check, check.includes("$1") ? [companyId] : []);
      if (!row.n) empty.push(`${path}: ${check}`);
    }
  }
  for (const [name, check] of Object.entries(REFERENCE_CHECKS)) {
    const [row] = await sql.unsafe(check, check.includes("$1") ? [companyId] : []);
    if (!row.n) empty.push(`${name}: ${check}`);
  }
  return empty;
}
