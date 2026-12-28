import { runAttemptSql, type AttemptStore } from "./lib/fakeAuthAttempts";
import { beforeEach, describe, expect, test, vi } from "vitest";
import app from "../src/routes/deliverySheetSync";
import { FEED_EPOCH, FEED_MAX_LIMIT, isSheetReady, normSheetDate, parseFromDate, parseLimit, parseSince, salesLocationRegion, sheetRegion, sheetReadinessWording, toSheetRecord, type FeedHeadRow } from "../src/lib/delivery-sheet-feed";
import { toOutstandingPoRecord, type PoFeedRow } from "../src/lib/delivery-sheet-po-feed";
import { toAssrContactRecord, toAssrLegRecords, type AssrFeedRow } from "../src/lib/delivery-sheet-assr-feed";

/* Phase 3's write leg goes through the PO editor's own writers (supplier-date
 * cascade, downstream lock, AutoCount enqueue), which need a Supabase client;
 * here they are recorded, and the route's decisions around them are what is
 * pinned. */
const po = vi.hoisted(() => ({
  cascade: vi.fn(async (_sb: unknown, _args: unknown) => ({ ok: true }) as { ok: true } | { ok: false; reason: string }),
  lock: vi.fn(async (_sb: unknown, _id: string) => null as { message: string } | null),
  enqueue: vi.fn(async (_sb: unknown, _opts: unknown) => true),
}));
vi.mock("../src/db/supabase", () => ({ isSupabaseConfigured: () => true, getSupabaseService: () => ({ fake: true }) }));
vi.mock("../src/scm/lib/po-supplier-date-cascade", async (orig) => ({
  ...(await orig<typeof import("../src/scm/lib/po-supplier-date-cascade")>()),
  cascadePoSupplierDate: (sb: unknown, args: unknown) => po.cascade(sb, args),
}));
vi.mock("../src/scm/lib/downstream-lock", () => ({ poHasDownstream: (sb: unknown, id: string) => po.lock(sb, id) }));
vi.mock("../src/scm/lib/autocount-outbox", () => ({ enqueueEdit: (sb: unknown, opts: unknown) => po.enqueue(sb, opts) }));

/* The HC Delivery sheet's ERP sync (owner 2026-09-15: stop the AutoCount pull,
 * feed the sheet from the ERP). Pins the shared-secret guard, the company
 * scoping of both legs, and the AutoCount-named record the sheet's writer
 * reads. The SQL itself runs against real Postgres in
 * tests-pg/deliverySheetFeedSql.pg.test.ts; here the D1 surface is a fake that
 * records what was issued. */

const KEY = "test-sheet-sync-key";
const HOUZS = 1;
const KEY_2990 = "test-sheet-sync-key-2990";
const CO_2990 = 2;

type Recorded = { sql: string; binds: unknown[] };
function fakeDb(answer: (sql: string, binds: unknown[]) => unknown) {
  const seen: Recorded[] = [];
  const attempts: AttemptStore = new Map();
  const db = {
    prepare(sql: string) {
      let binds: unknown[] = [];
      const stmt = {
        bind(...b: unknown[]) {
          binds = b;
          return stmt;
        },
        async all<T>() {
          seen.push({ sql, binds });
          const r = answer(sql, binds);
          return { results: (Array.isArray(r) ? r : []) as T[] };
        },
        async first<T>() {
          const counted = runAttemptSql(attempts, sql, binds);
          if (counted !== undefined) return counted as T | null;
          seen.push({ sql, binds });
          const r = answer(sql, binds);
          return (Array.isArray(r) ? r[0] ?? null : r ?? null) as T | null;
        },
        async run() {
          seen.push({ sql, binds });
          return { meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  };
  return { db, seen };
}

const HEAD: FeedHeadRow = {
  doc_no: "HC-SO-013495",
  linked_ac_docno: "SO-013495",
  so_date: "2026-08-20",
  ref: "HC12481",
  customer_so_no: "HC12481",
  branding: "AKEMI",
  debtor_name: "Wendy",
  phone: "60127712155",
  sales_location: "KL WAREHOUSE",
  agent: "LUCAS",
  salesperson_name: null,
  local_total_sen: 538800,
  balance_sen_live: 100000,
  remark2: null,
  remark3: "internal",
  remark4: "Done Scheduling",
  note: "lift access",
  processing_date: "2026-08-21",
  customer_delivery_date: "2026-10-01",
  address1: "12 Jalan Satu",
  address2: "Taman Dua",
  address3: null,
  address4: null,
  postcode: "43300",
  city: "Seri Kembangan",
  customer_state: "Selangor",
  customer_country: "Malaysia",
  venue: "Balakong Showroom",
  status: "CONFIRMED",
  delivery_message_status: "Pending Delivery (EM)",
  dp_remark: "ori 25 Jan",
  do_numbers: "HC-DO-2609-001",
  shipout_date: "2026-09-10",
  ctn: "5 ctn",
  em_delivery_status: "TO BRIGHTSUN",
  po_numbers: "PO-2609-001, PO-2609-002",
  last_modified_text: "2026-09-15 09:09:28.123456+00",
};

function env(db: unknown) {
  return { DB: db, SHEET_SYNC_KEY: KEY } as any;
}

describe("toSheetRecord — the AutoCount-named record the sheet writes", () => {
  test("keys the row on the AutoCount number and maps every column the writer reads", () => {
    const r = toSheetRecord(HEAD, [
      { doc_no: HEAD.doc_no, item_group: "MATTRESS", item_code: "M1", stock_status: "READY", cancelled: false },
      { doc_no: HEAD.doc_no, item_group: "ACCESSORIES", item_code: "A1", stock_status: "PENDING", cancelled: false },
    ]);
    expect(r.DocNo).toBe("SO-013495");
    expect(r.ErpDocNo).toBe("HC-SO-013495");
    expect(r.TransferTo).toBe("HC-DO-2609-001");
    expect(r.DocDate).toBe("2026-08-20");
    expect(r.SalesLocation).toBe("KL");
    expect(r.SalesAgent).toBeTruthy();
    expect(r.Total).toBe(5388);
    expect(r.SOUDF_BALANCE).toBe(1000);
    // No header Remarks 2 → the readiness wording the SO list derives.
    expect(r.Remark2).toBe("READY (PARTIAL)");
    expect(r.Ready).toBe(true);
    expect(r.SOUDF_PDate).toBe("2026-08-21");
    expect(r.SalesExemptionExpiryDate).toBe("2026-10-01");
    expect(r.Remark4).toBe("Done Scheduling");
    expect(r.SOUDF_ToPONo).toBe("PO-2609-001, PO-2609-002");
    expect(r.InvAddr3).toBe("43300 Seri Kembangan");
    expect(r.InvAddr4).toBe("Selangor");
    expect(r.Region).toBe("WEST");
    expect(r.SOUDF_VENUE).toBe("Balakong Showroom");
    expect(r.LastModified).toBe(HEAD.last_modified_text);
    expect(r.Ref).toBe("HC12481");
    expect(r.ShipoutDate).toBe("2026-09-10");
  });

  test("Ref = customer_so_no, else ref: the Ref No. last typed wins (owner 2026-12-10), a native order (ref NULL) still carries it", () => {
    // ERP frontend salesOrderRefOf reads customer_so_no || ref; every native ERP
    // order has ref NULL, so ref alone left them blank on the sheet.
    expect(toSheetRecord({ ...HEAD, ref: null, customer_so_no: "ZNT6068" }, []).Ref).toBe("ZNT6068");
    expect(toSheetRecord({ ...HEAD, ref: "AC-ORIGINAL-1", customer_so_no: "EDITED-1" }, []).Ref).toBe("EDITED-1");
    expect(toSheetRecord({ ...HEAD, ref: "AC-ONLY-2", customer_so_no: null }, []).Ref).toBe("AC-ONLY-2");
    expect(toSheetRecord({ ...HEAD, ref: null, customer_so_no: null }, []).Ref).toBeNull();
  });

  test("BUG-40 HC8962: a postcode corrected in the ERP replaces the migrated order's old town line", () => {
    const r = toSheetRecord(
      { ...HEAD, address1: "312, Jalan Banjaran Utama,", address2: "Kawasan Kempas Banjaran,",
        address3: "51200 Kuala Lumpur", address4: "Kuala Lumpur",
        postcode: "81200", city: "Johor Bahru", customer_state: "Johor" },
      [],
    );
    expect(r.InvAddr3).toBe("81200 Johor Bahru");
    expect(r.InvAddr4).toBe("Johor");
  });

  test("a native order keys on its own number; a Singapore address routes SG; a stored Remarks 2 wins", () => {
    const r = toSheetRecord(
      { ...HEAD, doc_no: "HC-SO-2609-078", linked_ac_docno: "HC-SO-2609-078", address3: "SINGAPORE 123456", remark2: "READY (PARTIAL)" },
      [],
    );
    expect(r.DocNo).toBe("HC-SO-2609-078");
    expect(r.Region).toBe("SG");
    expect(r.Remark2).toBe("READY (PARTIAL)");
  });

  test("BUG-52 HC12842: a native Singapore order sold from KL routes SG on its country", () => {
    const r = toSheetRecord(
      { ...HEAD, doc_no: "HC-SO-2609-110", linked_ac_docno: "HC-SO-2609-110",
        address1: "blk 314 jurong east st32", address2: "#06-233", address3: null, address4: null,
        postcode: "600314", city: "Jurong East", customer_state: "West", customer_country: "Singapore" },
      [],
    );
    expect(r.SalesLocation).toBe("KL");
    expect(r.InvAddr3).toBe("600314 Jurong East");
    expect(r.Region).toBe("SG");
    expect(toSheetRecord({ ...HEAD, customer_country: null }, []).Region).toBe("WEST");
  });

  test("SO-010791: a book-wrapped line 4 that is not a state gives way to the order's state", () => {
    const wrapped = { ...HEAD, address1: "A-12-13A, D'CLOVER RESIDENCES, DATARAN", address2: "SENTRAL DAMANSARA, NO.3, JALAN PJU 8/8B,",
      address3: "SENTRAL DAMANSARA, PJU 8 47820 Petaling", address4: "Jaya Selangor",
      postcode: "47820", city: "Petaling Jaya", customer_state: "Selangor" };
    const r = toSheetRecord(wrapped, []);
    expect(r.InvAddr4).toBe("Selangor");
    expect(r.InvAddr3).toBe("SENTRAL DAMANSARA, PJU 8 47820 Petaling Jaya Selangor");
  });

  test("a line 4 that IS a state stays, whatever its spelling or the state field", () => {
    const base = { ...HEAD, address3: "11900 Bayan Lepas", postcode: "11900", city: "Bayan Lepas" };
    expect(toSheetRecord({ ...base, address4: "Pulau Pinang.", customer_state: "Penang" }, []).InvAddr4).toBe("Penang");
    expect(toSheetRecord({ ...base, address4: "Sarawak", customer_state: "Penang" }, []).InvAddr4).toBe("Sarawak");
    expect(toSheetRecord({ ...base, address4: "Sarawak", customer_state: "Penang" }, []).InvAddr3).toBe("11900 Bayan Lepas");
  });

  test("a non-state line 4 with no usable state field passes through unchanged", () => {
    const r = toSheetRecord({ ...HEAD, address3: "L3", address4: "Taman Putra Prima", customer_state: null }, []);
    expect([r.InvAddr3, r.InvAddr4]).toEqual(["L3", "Taman Putra Prima"]);
    const sg = toSheetRecord({ ...HEAD, address3: "L3", address4: "Blk 9", customer_state: "West" }, []);
    expect([sg.InvAddr3, sg.InvAddr4]).toEqual(["L3", "Blk 9"]);
  });

  test("East Malaysia branches route EAST", () => {
    expect(toSheetRecord({ ...HEAD, sales_location: "SRW WAREHOUSE" }, []).Region).toBe("EAST");
  });

  test("DEV-25: Penang has one spelling on the sheet whether the order is native or AutoCount-era", () => {
    // Native ERP order: address4 blank, customer_state canonical "Pulau Pinang".
    expect(toSheetRecord({ ...HEAD, customer_state: "Pulau Pinang" }, []).InvAddr4).toBe("Penang");
    // AutoCount-era order: address4 typed by hand.
    expect(toSheetRecord({ ...HEAD, address4: "Penang" }, []).InvAddr4).toBe("Penang");
    expect(toSheetRecord({ ...HEAD, address4: "P.PINANG" }, []).InvAddr4).toBe("Penang");
    expect(toSheetRecord({ ...HEAD, address4: "KL" }, []).InvAddr4).toBe("Kuala Lumpur");
    // Not a state (a street line in address4) is left as typed when the order has no state of its own.
    expect(toSheetRecord({ ...HEAD, address4: "Lorong Lembah 3", customer_state: null }, []).InvAddr4).toBe("Lorong Lembah 3");
    expect(toAssrLegRecords({ ...ASSR, addr4: "Pulau Pinang" })[0]!.InvAddr4).toBe("Penang");
  });
});

describe("parsers", () => {
  test("since accepts the old script's checkpoint and Postgres's own timestamptz text", () => {
    expect(parseSince("")).toBe("2000-01-01 00:00:00");
    expect(parseSince("2026-09-15 17:09:28")).toBe("2026-09-15 17:09:28");
    expect(parseSince("2026-09-15 09:09:28.123456+00")).toBe("2026-09-15 09:09:28.123456+00");
    expect(parseSince("2026-09-15T09:09:28Z")).toBe("2026-09-15T09:09:28Z");
    expect(parseSince("yesterday")).toBeNull();
    expect(parseSince("2026-09-15'; DROP TABLE x; --")).toBeNull();
  });
  test("limit defaults and caps", () => {
    expect(parseLimit(undefined)).toBe(300);
    expect(parseLimit("50")).toBe(50);
    expect(parseLimit("99999")).toBe(1000);
  });
  test("sheet dates in both column formats", () => {
    expect(normSheetDate("2026/10/01")).toBe("2026-10-01");
    expect(normSheetDate("2026-10-01")).toBe("2026-10-01");
    expect(normSheetDate("")).toBeNull();
  });
});

describe("GET /so-since", () => {
  test("a wrong key is 401 before anything is read", async () => {
    const { db, seen } = fakeDb(() => []);
    const res = await app.request("/so-since", { headers: { "X-Intake-Key": "wrong" } }, env(db));
    expect(res.status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  test("a malformed checkpoint is 400, never bound into ::timestamptz", async () => {
    const { db, seen } = fakeDb(() => []);
    const res = await app.request("/so-since?since=last%20week", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(400);
    // The usage counter rides every AUTHENTICATED call, including this refusal
    // (that is what its errors column is for); nothing else may be issued.
    expect(seen.filter((s) => !/sheet_sync_usage/.test(s.sql))).toHaveLength(0);
  });

  test("refuses with 503 when the companies master has no HOUZS row", async () => {
    const { db } = fakeDb((sql) => (/FROM companies/i.test(sql) ? null : []));
    const res = await app.request("/so-since", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "company_unresolved" });
  });

  test("reads the secret's company only, pages by LastModified and hands back the next checkpoint", async () => {
    const { db, seen } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM scm\.mfg_sales_orders so/.test(sql)) return [HEAD];
      if (/FROM scm\.mfg_sales_order_items WHERE doc_no IN/.test(sql))
        return [{ doc_no: HEAD.doc_no, item_group: "MATTRESS", item_code: "M1", stock_status: "READY", cancelled: false }];
      return [];
    });
    const res = await app.request(
      "/so-since?since=2026-09-01%2000:00:00&limit=1",
      { headers: { "X-Intake-Key": KEY } },
      env(db),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.count).toBe(1);
    expect(body.records[0].DocNo).toBe("SO-013495");
    expect(body.records[0].Remark2).toBe("READY");
    expect(body.next_since).toBe(HEAD.last_modified_text);
    expect(body.has_more).toBe(true);
    const feed = seen.find((s) => /FROM scm\.mfg_sales_orders so/.test(s.sql))!;
    expect(feed.binds).toEqual([HOUZS, "2026-09-01 00:00:00", 1]);
    expect(feed.sql).toContain("so.company_id = ?1");
    const lines = seen.find((s) => /mfg_sales_order_items WHERE doc_no IN/.test(s.sql))!;
    expect(lines.binds).toEqual(["HC-SO-013495"]);
  });

  test("a failed head read is 502, not an empty page that would advance nothing and hide the outage", async () => {
    const { db } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM scm\.mfg_sales_orders so/.test(sql)) throw new Error("connection reset");
      return [];
    });
    const res = await app.request("/so-since", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(502);
  });
});

describe("GET /overdue and /balance-collection — the two daily lists (phase 2)", () => {
  test("overdue: undelivered orders past their delivery date, Malaysian day, company-scoped, oldest first", async () => {
    const { db, seen } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM scm\.mfg_sales_orders so/.test(sql)) return [{ ...HEAD, customer_delivery_date: "2026-08-01" }];
      return [];
    });
    const res = await app.request("/overdue", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.count).toBe(1);
    expect(body.records[0]).toMatchObject({ DocNo: "SO-013495", SalesExemptionExpiryDate: "2026-08-01", SOUDF_VENUE: "Balakong Showroom" });
    const feed = seen.find((s) => /FROM scm\.mfg_sales_orders so/.test(s.sql))!;
    expect(feed.binds).toEqual([HOUZS]);
    expect(feed.sql).toContain("t.status NOT IN ('CLOSED', 'DELIVERED', 'INVOICED')");
    expect(feed.sql).toContain("t.customer_delivery_date::date < (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date");
    expect(feed.sql).toContain("ORDER BY t.customer_delivery_date, t.doc_no");
    // Full state, no cursor: no PAGINATION limit (the base feed's `LIMIT 1`
    // lateral for the latest-DO lookup is not a bound `LIMIT ?`).
    expect(feed.sql).not.toMatch(/LIMIT\s+\?/);
  });

  test("balance-collection: delivered orders still owing, company-scoped", async () => {
    const { db, seen } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM scm\.mfg_sales_orders so/.test(sql)) return [{ ...HEAD, status: "DELIVERED", balance_sen_live: 250000 }];
      return [];
    });
    const res = await app.request("/balance-collection", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.records[0]).toMatchObject({ DocNo: "SO-013495", SOUDF_BALANCE: 2500, Status: "DELIVERED" });
    const feed = seen.find((s) => /FROM scm\.mfg_sales_orders so/.test(s.sql))!;
    expect(feed.binds).toEqual([HOUZS]);
    expect(feed.sql).toContain("t.status IN ('CLOSED', 'DELIVERED', 'INVOICED')");
    expect(feed.sql).toContain("t.balance_sen_live > 0");
  });

  test("both lists are 401 on a wrong key and 503 without a HOUZS row", async () => {
    const { db } = fakeDb((sql) => (/FROM companies/i.test(sql) ? null : []));
    for (const path of ["/overdue", "/balance-collection"]) {
      expect((await app.request(path, { headers: { "X-Intake-Key": "wrong" } }, env(db))).status).toBe(401);
      expect((await app.request(path, { headers: { "X-Intake-Key": KEY } }, env(db))).status).toBe(503);
    }
  });
});

describe("POST /updates — col A → remark4, col O → customer_delivery_date", () => {
  function post(body: unknown, answer: (sql: string, binds: unknown[]) => unknown) {
    const { db, seen } = fakeDb(answer);
    return app
      .request(
        "/updates",
        { method: "POST", headers: { "X-Intake-Key": KEY, "content-type": "application/json" }, body: JSON.stringify(body) },
        env(db),
      )
      .then(async (res) => ({ res, body: (await res.json()) as any, seen }));
  }

  test("writes both columns, scoped to the secret's company, found by the sheet's AutoCount number", async () => {
    const { res, body, seen } = await post(
      { updates: [{ DocNo: "SO-013495", Remark4: "Done Scheduling", ExpiryDate: "2026/10/01" }] },
      (sql) =>
        /FROM companies/i.test(sql)
          ? { id: HOUZS }
          : /UPDATE scm\.mfg_sales_orders/.test(sql)
            ? [{ doc_no: "HC-SO-013495", sheet_doc_no: "SO-013495" }]
            : [],
    );
    expect(res.status).toBe(200);
    expect(body.written).toBe(1);
    expect(body.results[0]).toMatchObject({ DocNo: "SO-013495", ErpDocNo: "HC-SO-013495", ok: true, delivery_date: "2026-10-01" });
    const upd = seen.find((s) => /UPDATE scm\.mfg_sales_orders/.test(s.sql))!;
    expect(upd.binds).toEqual(["SO-013495", "Done Scheduling", "2026-10-01", HOUZS]);
    expect(upd.sql).toContain("so.company_id = ?");
    expect(upd.sql).toContain("so.linked_ac_docno = v.sheet_doc_no OR so.doc_no = v.sheet_doc_no");
  });

  test("one statement per batch: a blank date keeps the ERP's date, an absent Remark4 keeps the remark, a row with neither is skipped, a repeated Doc. No. is sent once (last wins)", async () => {
    const { body, seen } = await post(
      {
        updates: [
          { DocNo: "SO-1", Remark4: "", ExpiryDate: "" },
          { DocNo: "SO-2", ExpiryDate: "2026-10-02" },
          { DocNo: "SO-3" },
          { DocNo: "SO-1", Remark4: "Done Scheduling" },
        ],
      },
      (sql) => (/FROM companies/i.test(sql) ? { id: HOUZS } : /UPDATE/.test(sql) ? [{ doc_no: "HC-SO-1", sheet_doc_no: "SO-1" }] : []),
    );
    const upds = seen.filter((s) => /UPDATE scm\.mfg_sales_orders/.test(s.sql));
    expect(upds).toHaveLength(1);
    expect(upds[0]!.binds).toEqual(["SO-1", "Done Scheduling", null, "SO-2", null, "2026-10-02", HOUZS]);
    expect(upds[0]!.sql).toContain("(VALUES (?::text, ?::text, ?::date), (?::text, ?::text, ?::date))");
    expect(body.results[2]).toMatchObject({ DocNo: "SO-3", skipped: "nothing_to_write" });
    // Both SO-1 rows report the write; SO-2 found no order.
    expect(body.results[0]).toMatchObject({ DocNo: "SO-1", ok: true });
    expect(body.results[3]).toMatchObject({ DocNo: "SO-1", ok: true });
    expect(body.results[1]).toMatchObject({ DocNo: "SO-2", skipped: "no_order" });
    expect(body.written).toBe(2);
  });

  test("an unknown or other-company Doc. No. writes nothing and says so", async () => {
    const { body } = await post(
      { updates: [{ DocNo: "2990-SO-2609-001", Remark4: "x" }] },
      (sql) => (/FROM companies/i.test(sql) ? { id: HOUZS } : []),
    );
    expect(body.written).toBe(0);
    expect(body.results[0]).toMatchObject({ skipped: "no_order" });
  });

  test("BUG-49: the 2990 key writes a 2990 order's date back, scoped to 2990, never to HOUZS", async () => {
    const { db, seen } = fakeDb((sql, binds) =>
      /FROM companies/i.test(sql)
        ? binds[0] === "2990" ? { id: CO_2990 } : { id: HOUZS }
        : /UPDATE scm\.mfg_sales_orders/.test(sql)
          ? [{ doc_no: "2990-SO-2608-019", sheet_doc_no: "2990-SO-2608-019" }]
          : [],
    );
    const res = await app.request(
      "/updates",
      {
        method: "POST",
        headers: { "X-Intake-Key": KEY_2990, "content-type": "application/json" },
        body: JSON.stringify({ updates: [{ DocNo: "2990-SO-2608-019", Remark4: "", ExpiryDate: "2026/10/20" }] }),
      },
      { DB: db, SHEET_SYNC_KEY: KEY, SHEET_SYNC_KEY_2990: KEY_2990 } as any,
    );
    const body = (await res.json()) as any;
    expect(res.status).toBe(200);
    expect(body.results[0]).toMatchObject({ DocNo: "2990-SO-2608-019", ok: true, delivery_date: "2026-10-20" });
    expect(seen.find((s) => /FROM companies/i.test(s.sql))!.binds).toEqual(["2990"]);
    const upd = seen.find((s) => /UPDATE scm\.mfg_sales_orders/.test(s.sql))!;
    expect(upd.binds).toEqual(["2990-SO-2608-019", "", "2026-10-20", CO_2990]);
  });

  test("BUG-49: the 2990 key opens /updates only, and nothing at all while it is unset", async () => {
    const { db } = fakeDb(() => ({ id: CO_2990 }));
    const withKey = { DB: db, SHEET_SYNC_KEY: KEY, SHEET_SYNC_KEY_2990: KEY_2990 } as any;
    const feed = await app.request("/so-since", { headers: { "X-Intake-Key": KEY_2990 } }, withKey);
    expect(feed.status).toBe(401);
    const unset = await app.request(
      "/updates",
      { method: "POST", headers: { "X-Intake-Key": KEY_2990, "content-type": "application/json" }, body: "{}" },
      env(db),
    );
    expect(unset.status).toBe(401);
  });

  test("a wrong key is 401; more than the cap is 413", async () => {
    const { db } = fakeDb(() => []);
    const bad = await app.request(
      "/updates",
      { method: "POST", headers: { "X-Intake-Key": "wrong", "content-type": "application/json" }, body: "{}" },
      env(db),
    );
    expect(bad.status).toBe(401);
    const { res } = await post({ updates: Array.from({ length: 301 }, () => ({ DocNo: "x", Remark4: "y" })) }, () => ({ id: HOUZS }));
    expect(res.status).toBe(413);
  });
});

/* Phase 3 (owner 2026-09-16: 「第三期换 Outstanding PO」) — the Outstanding PO
 * tab and the three supplier delivery dates written back. */
const PO_LINE: PoFeedRow = {
  po_id: "9d2b9f8e-0000-4000-8000-000000000001",
  po_number: "HC-PO-2609-021",
  linked_ac_docno: "PO-004521",
  status: "SUBMITTED",
  on_hold: false,
  so_doc_no: "HC-SO-013495",
  so_ac_docno: "SO-013495",
  creditor_code: "400-S001",
  creditor_name: "Sleep Well Sdn Bhd",
  item_code: "M1",
  item_description: "Queen mattress",
  description2: "Firm",
  location: "KL",
  item_group: "MATTRESS",
  doc_date: "2026-09-01",
  remaining_qty: 2,
  delivery_date: "2026-09-20",
  supplier_delivery_date_2: "2026-09-25",
  supplier_delivery_date_3: null,
  supplier_delivery_date_4: null,
};

describe("GET /outstanding-po — the Outstanding PO tab", () => {
  test("maps every column the tab writes, keyed on the book's numbers", () => {
    expect(toOutstandingPoRecord(PO_LINE)).toEqual({
      DocNo: "PO-004521",
      ErpDocNo: "HC-PO-2609-021",
      SODocNo: "SO-013495",
      CreditorCode: "400-S001",
      CreditorName: "Sleep Well Sdn Bhd",
      ItemCode: "M1",
      ItemDescription: "Queen mattress",
      ItemDescription2: "Firm",
      Location: "KL",
      ItemGroup: "MATTRESS",
      DocDate: "2026-09-01",
      RemainingQty: 2,
      DeliveryDate: "2026-09-20",
      SupplierDeliveryDate1: "2026-09-25",
      SupplierDeliveryDate2: null,
      SupplierDeliveryDate3: null,
      Status: "SUBMITTED",
      OnHold: false,
    });
    // An ERP-made PO keys on its own number; a line without a source order has no SO Doc No.
    expect(toOutstandingPoRecord({ ...PO_LINE, linked_ac_docno: null, so_ac_docno: null, so_doc_no: null, description2: " " }))
      .toMatchObject({ DocNo: "HC-PO-2609-021", SODocNo: null, ItemDescription2: null });
  });

  test("outstanding = the PO list's own roll-up, lines with quantity left, this company only", async () => {
    const { db, seen } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM scm\.purchase_order_items i/.test(sql)) return [PO_LINE];
      return [];
    });
    const res = await app.request("/outstanding-po", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.count).toBe(1);
    expect(body.records[0]).toMatchObject({ DocNo: "PO-004521", RemainingQty: 2 });
    const feed = seen.find((s) => /FROM scm\.purchase_order_items i/.test(s.sql))!;
    expect(feed.binds).toEqual([HOUZS]);
    expect(feed.sql).toContain("po.company_id = ?1");
    expect(feed.sql).toContain("po.status::text IN ('PARTIALLY_RECEIVED', 'SUBMITTED')");
    expect(feed.sql).toContain("i.qty - COALESCE(i.received_qty, 0) > 0");
  });

  test("401 on a wrong key, 503 without a HOUZS row", async () => {
    const { db } = fakeDb((sql) => (/FROM companies/i.test(sql) ? null : []));
    expect((await app.request("/outstanding-po", { headers: { "X-Intake-Key": "wrong" } }, env(db))).status).toBe(401);
    expect((await app.request("/outstanding-po", { headers: { "X-Intake-Key": KEY } }, env(db))).status).toBe(503);
  });
});

describe("POST /po-dates — Supplier Delivery Date 1/2/3 → supplier_delivery_date_2/3/4", () => {
  const HEAD = {
    id: PO_LINE.po_id,
    po_number: "HC-PO-2609-021",
    linked_ac_docno: "PO-004521",
    status: "SUBMITTED",
    company_id: HOUZS,
    supplier_delivery_date_2: "2026-09-25",
    supplier_delivery_date_3: null,
    supplier_delivery_date_4: null,
  };
  beforeEach(() => {
    po.cascade.mockClear();
    po.lock.mockClear();
    po.enqueue.mockClear();
    po.cascade.mockResolvedValue({ ok: true });
    po.lock.mockResolvedValue(null);
    po.enqueue.mockResolvedValue(true);
  });
  type Head = typeof HEAD;
  function post(body: unknown, heads: Head[] = [HEAD]) {
    // The heads read answers each sheet number it was asked for, as the JOIN would.
    const { db, seen } = fakeDb((sql, binds) =>
      /FROM companies/i.test(sql)
        ? { id: HOUZS }
        : /scm\.purchase_orders po/.test(sql)
          ? heads.flatMap((h) => {
              const key = [h.linked_ac_docno, h.po_number].find((k) => k && binds.includes(k));
              return key ? [{ ...h, sheet_doc_no: key }] : [];
            })
          : [],
    );
    return app
      .request(
        "/po-dates",
        { method: "POST", headers: { "X-Intake-Key": KEY, "content-type": "application/json" }, body: JSON.stringify(body) },
        env(db),
      )
      .then(async (res) => ({ res, body: (await res.json()) as any, seen }));
  }

  test("a moved date is cascaded to header + lines through the PO editor's writer, then queued to AutoCount once", async () => {
    const { res, body, seen } = await post({
      updates: [{ DocNo: "PO-004521", SupplierDeliveryDate1: "2026/09/25", SupplierDeliveryDate2: "2026-10-02" }],
    });
    expect(res.status).toBe(200);
    expect(body.written).toBe(1);
    expect(body.results[0]).toMatchObject({ DocNo: "PO-004521", ErpDocNo: "HC-PO-2609-021", ok: true, written: { supplier_delivery_date_3: "2026-10-02" }, queued: true });
    const heads = seen.find((s) => /scm\.purchase_orders po/.test(s.sql))!;
    expect(heads.binds).toEqual(["PO-004521", HOUZS]);
    expect(heads.sql).toContain("po.linked_ac_docno = v.sheet_doc_no OR po.po_number = v.sheet_doc_no");
    expect(heads.sql).toContain("po.company_id = ?");
    // Slot 2 already held 09-25, so only slot 3 is written.
    expect(po.cascade).toHaveBeenCalledTimes(1);
    expect(po.cascade.mock.calls[0]![1]).toMatchObject({ companyId: HOUZS, poId: PO_LINE.po_id, slot: 3, date: "2026-10-02", applyToLines: true, actor: null });
    expect(po.lock).toHaveBeenCalledWith({ fake: true }, PO_LINE.po_id);
    expect(po.enqueue).toHaveBeenCalledTimes(1);
    expect(po.enqueue.mock.calls[0]![1]).toMatchObject({ companyId: HOUZS, docType: "PO", docId: PO_LINE.po_id });
  });

  test("dates the ERP already holds write nothing and queue nothing; a blank keeps the ERP's date", async () => {
    const { body } = await post({ updates: [{ DocNo: "HC-PO-2609-021", SupplierDeliveryDate1: "2026-09-25", SupplierDeliveryDate2: "" }] });
    expect(body.written).toBe(0);
    expect(body.results[0]).toMatchObject({ ok: true, unchanged: true });
    expect(po.cascade).not.toHaveBeenCalled();
    expect(po.enqueue).not.toHaveBeenCalled();
  });

  test("a PO with a live GRN is locked, a received PO is refused, a cascade failure is reported — none of them queue", async () => {
    po.lock.mockResolvedValueOnce({ message: "PO has a live GRN" });
    const locked = await post({ updates: [{ DocNo: "PO-004521", SupplierDeliveryDate3: "2026-10-09" }] });
    expect(locked.body.results[0]).toMatchObject({ skipped: "po_locked", message: "PO has a live GRN" });
    expect(po.cascade).not.toHaveBeenCalled();

    const received = await post({ updates: [{ DocNo: "PO-004521", SupplierDeliveryDate3: "2026-10-09" }] }, [{ ...HEAD, status: "RECEIVED" }]);
    expect(received.body.results[0]).toMatchObject({ skipped: "po_not_outstanding", status: "RECEIVED" });
    expect(po.lock).toHaveBeenCalledTimes(1);

    po.cascade.mockResolvedValueOnce({ ok: false, reason: "Header updated but lines failed: boom" });
    const failed = await post({ updates: [{ DocNo: "PO-004521", SupplierDeliveryDate3: "2026-10-09" }] });
    expect(failed.body.results[0]).toMatchObject({ error: "Header updated but lines failed: boom", written: {} });
    expect(failed.body.written).toBe(0);
    expect(po.enqueue).not.toHaveBeenCalled();
  });

  test("validation per row: no Doc No., a bad date, nothing to write, an unknown PO; one PO's lines merge into one write", async () => {
    const { body, seen } = await post({
      updates: [
        { SupplierDeliveryDate1: "2026-10-01" },
        { DocNo: "PO-004521", SupplierDeliveryDate1: "soon" },
        { DocNo: "PO-004521" },
        { DocNo: "PO-999999", SupplierDeliveryDate1: "2026-10-01" },
        { DocNo: "PO-004521", SupplierDeliveryDate2: "2026-10-02" },
        { DocNo: "PO-004521", SupplierDeliveryDate3: "2026-10-03" },
      ],
    });
    expect(body.results[0]).toMatchObject({ skipped: "no_doc_no" });
    expect(body.results[1]).toMatchObject({ skipped: "bad_date", field: "SupplierDeliveryDate1" });
    expect(body.results[2]).toMatchObject({ skipped: "nothing_to_write" });
    expect(body.results[3]).toMatchObject({ DocNo: "PO-999999", skipped: "no_order" });
    expect(body.results[4]).toMatchObject({ ok: true, written: { supplier_delivery_date_3: "2026-10-02", supplier_delivery_date_4: "2026-10-03" } });
    expect(body.results[5]).toMatchObject({ ok: true });
    expect(body.written).toBe(2);
    const heads = seen.filter((s) => /scm\.purchase_orders po/.test(s.sql));
    expect(heads).toHaveLength(1);
    expect(heads[0]!.binds).toEqual(["PO-999999", "PO-004521", HOUZS]);
    expect(heads[0]!.sql).toContain("(VALUES (?::text), (?::text))");
    expect(po.cascade).toHaveBeenCalledTimes(2);
    expect(po.enqueue).toHaveBeenCalledTimes(1);
  });

  test("dry_run reports what would move, after the lock check, and writes and queues nothing", async () => {
    const { body } = await post({
      dry_run: true,
      updates: [{ DocNo: "PO-004521", SupplierDeliveryDate1: "2026-09-25", SupplierDeliveryDate2: "2026-10-02" }],
    });
    expect(body.dry_run).toBe(true);
    expect(body.written).toBe(0);
    expect(body.results[0]).toMatchObject({
      ok: true,
      dry_run: true,
      would_write: { supplier_delivery_date_3: "2026-10-02" },
      current: { supplier_delivery_date_2: "2026-09-25", supplier_delivery_date_3: null },
    });
    expect(po.lock).toHaveBeenCalledTimes(1);
    expect(po.cascade).not.toHaveBeenCalled();
    expect(po.enqueue).not.toHaveBeenCalled();
  });

  test("a wrong key is 401; more than the cap is 413", async () => {
    const { db } = fakeDb(() => []);
    const bad = await app.request(
      "/po-dates",
      { method: "POST", headers: { "X-Intake-Key": "wrong", "content-type": "application/json" }, body: "{}" },
      env(db),
    );
    expect(bad.status).toBe(401);
    const { res } = await post({ updates: Array.from({ length: 301 }, () => ({ DocNo: "x", SupplierDeliveryDate1: "2026-10-01" })) });
    expect(res.status).toBe(413);
  });
});

/* Owner 2026-09-17: 「我只要 Ready / ready partial 才同步进去」 — an order may ENTER
 * the sheet only when Remarks 2 says READY or READY (PARTIAL). */
describe("the READY gate", () => {
  test("READY and READY (PARTIAL) pass, typed or derived; a list of the groups that are in does not", () => {
    for (const ok of ["READY", "ready", "READY (PARTIAL)", "Ready (partial)"]) expect(isSheetReady(ok)).toBe(true);
    for (const no of ["ACC", "BEDFRAME", "MATTRESS/ACC", "BEDFRAME/ACC", "", null, "NOT READY", "READYING"]) expect(isSheetReady(no)).toBe(false);
    expect(sheetReadinessWording("PARTIAL")).toBe("READY (PARTIAL)");
    expect(sheetReadinessWording("READY")).toBe("READY");
    expect(sheetReadinessWording("ACC")).toBe("ACC");
    expect(sheetReadinessWording("")).toBeNull();
  });

  test("live lines that prove READY win over a frozen partial-groups remark; a genuinely partial typed remark is kept; no remark and short lines is not ready", () => {
    const readyLine = { doc_no: HEAD.doc_no, item_group: "MATTRESS", item_code: "M1", stock_status: "READY", cancelled: false };
    const shortLine = { doc_no: HEAD.doc_no, item_group: "BEDFRAME", item_code: "B1", stock_status: "PENDING", cancelled: false };
    expect(toSheetRecord(HEAD, [readyLine])).toMatchObject({ Remark2: "READY", Ready: true });
    expect(toSheetRecord(HEAD, [readyLine, shortLine])).toMatchObject({ Remark2: "MATTRESS", Ready: false });
    // Owner report 2026-09-17: a migrated order fully allocated in the ERP (every
    // line READY, SO at READY_TO_SHIP) still showed its frozen AutoCount word
    // ("BEDFRAME"/"ACC/BEDFRAME") on the sheet, because the header snapshot the
    // ERP never updates won over the live lines. The live READY wins now.
    expect(toSheetRecord({ ...HEAD, remark2: "ACC" }, [readyLine])).toMatchObject({ Remark2: "READY", Ready: true });
    expect(toSheetRecord({ ...HEAD, remark2: "BEDFRAME/ACC" }, [readyLine])).toMatchObject({ Remark2: "READY", Ready: true });
    // A genuinely partial order (a main line still short) keeps its typed word.
    expect(toSheetRecord({ ...HEAD, remark2: "BEDFRAME/ACC" }, [readyLine, shortLine])).toMatchObject({ Remark2: "BEDFRAME/ACC", Ready: false });
    expect(toSheetRecord({ ...HEAD, remark2: "READY (PARTIAL)" }, [shortLine])).toMatchObject({ Ready: true });
    expect(toSheetRecord(HEAD, [])).toMatchObject({ Remark2: null, Ready: false });
  });

  test("GET /ready-open returns only the READY ones of the open orders since the date, company-scoped", async () => {
    expect(parseFromDate("2026-09-15")).toBe("2026-09-15");
    expect(parseFromDate("2026/09/15")).toBeNull();
    expect(parseFromDate("2026-09-15'; --")).toBeNull();
    const { db, seen } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM scm\.mfg_sales_orders so/.test(sql)) return [HEAD, { ...HEAD, doc_no: "HC-SO-2609-090", linked_ac_docno: null }];
      if (/FROM scm\.mfg_sales_order_items/.test(sql))
        return [
          { doc_no: "HC-SO-013495", item_group: "MATTRESS", item_code: "M1", stock_status: "READY", cancelled: false },
          { doc_no: "HC-SO-2609-090", item_group: "MATTRESS", item_code: "M1", stock_status: "PENDING", cancelled: false },
        ];
      return [];
    });
    const res = await app.request("/ready-open?from=2026-09-15", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ count: 1, scanned: 2, from: "2026-09-15" });
    expect(body.records[0]).toMatchObject({ DocNo: "SO-013495", Ready: true });
    const feed = seen.find((s) => /FROM scm\.mfg_sales_orders so/.test(s.sql))!;
    // ?2 = order date, ?3 = became-ready day; both bound to the from-date.
    expect(feed.binds).toEqual([HOUZS, "2026-09-15", "2026-09-15"]);
    expect(feed.sql).toContain("t.status NOT IN ('CLOSED', 'DELIVERED', 'INVOICED')");
    expect(feed.sql).toContain("t.so_date::date >= ?2::date");
    // The became-ready arm: a pre-cutover order that entered READY_TO_SHIP after it.
    expect(feed.sql).toContain("FROM scm.mfg_so_status_changes sc");
    expect(feed.sql).toContain("sc.to_status = 'READY_TO_SHIP'");
    expect(feed.sql).toContain("?3::date");
  });

  test("/ready-open: a bad from is 400 before any read; a wrong key is 401", async () => {
    const { db, seen } = fakeDb(() => []);
    expect((await app.request("/ready-open?from=yesterday", { headers: { "X-Intake-Key": KEY } }, env(db))).status).toBe(400);
    expect((await app.request("/ready-open", { headers: { "X-Intake-Key": KEY } }, env(db))).status).toBe(400);
    // Both refusals are authenticated, so the usage counter records them; no
    // feed statement may be issued.
    expect(seen.filter((s) => !/sheet_sync_usage/.test(s.sql))).toHaveLength(0);
    expect((await app.request("/ready-open?from=2026-09-15", { headers: { "X-Intake-Key": "wrong" } }, env(db))).status).toBe(401);
  });
});

/* Reconcile support (owner 2026-09-20): live readiness for the DocNos a tab
 * currently holds, so the Apps Script can flip stale product-words to READY and
 * delete the genuinely-not-ready rows, while LEAVING rows the ERP does not own. */
describe("POST /prune-check", () => {
  test("live readiness + delivered-safe Deletable: stale flips READY, undelivered-short is deletable, delivered is kept, unknown is found:false", async () => {
    const { db, seen } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM scm\.mfg_sales_orders so/.test(sql))
        return [
          { doc_no: "HC-SO-013495", linked_ac_docno: "SO-013495", remark2: "BEDFRAME", status: "READY_TO_SHIP" }, // frozen word, lines all in -> READY (keep)
          { doc_no: "HC-SO-2609-078", linked_ac_docno: "HC-SO-2609-078", remark2: null, status: "CONFIRMED" }, // undelivered, main pending -> DELETE
          { doc_no: "HC-SO-000012", linked_ac_docno: "SO-000012", remark2: null, status: "DELIVERED" }, // delivered + main pending -> KEEP (record)
        ];
      if (/FROM scm\.mfg_sales_order_items WHERE doc_no IN/.test(sql))
        return [
          { doc_no: "HC-SO-013495", item_group: "BEDFRAME", item_code: "B1", stock_status: "READY", cancelled: false },
          { doc_no: "HC-SO-2609-078", item_group: "BEDFRAME", item_code: "B2", stock_status: "PENDING", cancelled: false },
          { doc_no: "HC-SO-000012", item_group: "BEDFRAME", item_code: "B3", stock_status: "PENDING", cancelled: false },
        ];
      return [];
    });
    const res = await app.request(
      "/prune-check",
      { method: "POST", headers: { "X-Intake-Key": KEY, "content-type": "application/json" }, body: JSON.stringify({ doc_nos: ["SO-013495", "HC-SO-2609-078", "SO-000012", "SO-999999"] }) },
      env(db),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.count).toBe(4);
    expect(body.found).toBe(3);
    expect(body.would_remove).toBe(1); // only the undelivered, main-short one
    const by = Object.fromEntries(body.results.map((r: any) => [r.DocNo, r]));
    expect(by["SO-013495"]).toMatchObject({ found: true, Ready: true, Remark2: "READY", ErpDocNo: "HC-SO-013495", Deletable: false });
    expect(by["HC-SO-2609-078"]).toMatchObject({ found: true, Ready: false, Status: "CONFIRMED", Deletable: true });
    expect(by["SO-000012"]).toMatchObject({ found: true, Ready: false, Status: "DELIVERED", Deletable: false }); // delivered protected
    expect(by["SO-999999"]).toMatchObject({ found: false, Deletable: false });
    const heads = seen.find((s) => /FROM scm\.mfg_sales_orders so/.test(s.sql))!;
    expect(heads.binds[0]).toBe(HOUZS);
    expect(heads.sql).toContain("so.status::text AS status");
  });

  test("a wrong key is 401 before any read; a body without doc_nos is 400", async () => {
    const { db, seen } = fakeDb((sql) => (/FROM companies/i.test(sql) ? { id: HOUZS } : []));
    expect((await app.request("/prune-check", { method: "POST", headers: { "X-Intake-Key": "wrong", "content-type": "application/json" }, body: "{}" }, env(db))).status).toBe(401);
    expect(seen).toHaveLength(0);
    expect((await app.request("/prune-check", { method: "POST", headers: { "X-Intake-Key": KEY, "content-type": "application/json" }, body: JSON.stringify({ foo: 1 }) }, env(db))).status).toBe(400);
  });
});

describe("POST /feed-by-docnos — manual restore, full records, NO readiness gate", () => {
  test("returns full records for the requested DocNos incl. a not-ready one, company-scoped, DocNos bound once", async () => {
    const { db, seen } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM scm\.mfg_sales_orders so/.test(sql))
        return [
          { ...HEAD, doc_no: "HC-SO-012596", linked_ac_docno: "SO-012596", remark2: null }, // main all ready
          { ...HEAD, doc_no: "HC-SO-013020", linked_ac_docno: "SO-013020", remark2: "BEDFRAME" }, // a mattress still pending
        ];
      if (/FROM scm\.mfg_sales_order_items WHERE doc_no IN/.test(sql))
        return [
          { doc_no: "HC-SO-012596", item_group: "BEDFRAME", item_code: "B1", stock_status: "READY", cancelled: false },
          { doc_no: "HC-SO-013020", item_group: "MATTRESS", item_code: "M1", stock_status: "PENDING", cancelled: false },
        ];
      return [];
    });
    const res = await app.request(
      "/feed-by-docnos",
      { method: "POST", headers: { "X-Intake-Key": KEY, "content-type": "application/json" }, body: JSON.stringify({ doc_nos: ["SO-012596", "SO-013020", "SO-012596"] }) },
      env(db),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.requested).toBe(2); // deduped
    expect(body.count).toBe(2); // BOTH returned, including the not-ready one (no gate)
    expect(body.records.map((r: any) => r.DocNo).sort()).toEqual(["SO-012596", "SO-013020"]);
    const feed = seen.find((s) => /FROM scm\.mfg_sales_orders so/.test(s.sql))!;
    expect(feed.binds[0]).toBe(HOUZS); // company scope first
    expect(feed.binds).toHaveLength(3); // company + the 2 doc numbers bound ONCE (?2.. reused for both IN lists)
  });

  test("a wrong key is 401 before any read; a body without doc_nos is 400", async () => {
    const { db, seen } = fakeDb((sql) => (/FROM companies/i.test(sql) ? { id: HOUZS } : []));
    expect((await app.request("/feed-by-docnos", { method: "POST", headers: { "X-Intake-Key": "wrong", "content-type": "application/json" }, body: "{}" }, env(db))).status).toBe(401);
    expect(seen).toHaveLength(0);
    expect((await app.request("/feed-by-docnos", { method: "POST", headers: { "X-Intake-Key": KEY, "content-type": "application/json" }, body: JSON.stringify({ foo: 1 }) }, env(db))).status).toBe(400);
  });
});

/* Owner 2026-09-17: a Service Case's inspection / pickup / delivery legs reach
 * the sheet only when OUR OWN team drives them. The SQL runs against real
 * Postgres in tests-pg/deliverySheetAssrFeedSql.pg.test.ts; here the mapper's
 * expansion and the route's shape / gating are pinned. */
const ASSR: AssrFeedRow = {
  assr_no: "ASSR/2609-012",
  doc_no: "SO-2609-012",
  complained_date: "2026-09-10",
  ref_no: "REF012",
  po_no: "PO-012",
  status: "In Progress",
  stage: "pending_supplier_pickup",
  customer_name: "Wendy",
  phone: "60127712155",
  location: "KL WAREHOUSE",
  sales_agent: "LUCAS",
  delivery_order: "HC-DO-2609-050",
  addr1: "12 Jalan Satu",
  addr2: "Taman Dua",
  addr3: null,
  addr4: "Selangor",
  inspection_by: "own",
  inspection_visit_at: "2026-09-20",
  pickup_by: "customer",
  customer_pickup_at: "2026-09-21",
  delivery_by: "own",
  do_date: "2026-09-25",
  case_postcode: null,
  case_city: null,
  case_state: null,
  customer_country: null,
  so_postcode: null,
  so_city: null,
  so_state: null,
  last_modified_text: "2026-09-17 09:09:28.123456+00",
};

describe("toAssrLegRecords — one own-team leg per set date, in the sheet's record shape", () => {
  test("all three legs: col B keyed <S/O>-<SERVICE|PICKUP|INSPECTION>, col C the ASSR number, each on its own date", () => {
    const legs = toAssrLegRecords(ASSR);
    expect(legs.map((l) => l.Kind)).toEqual(["INSPECT", "PICKUP", "DELIVERY"]);
    const by = Object.fromEntries(legs.map((l) => [l.Kind, l]));
    // col B = S/O-<word> (delivery-back = SERVICE); col C (TransferTo) = the ASSR
    // number, which syncDeliveryDateToASSR reads to write a scheduled date back.
    // Farra parity: col D complaint date, col E "<ref>-<word>", col F the word, col AA the PO.
    expect(by.INSPECT).toMatchObject({
      DocNo: "SO-2609-012-INSPECTION", ErpDocNo: "ASSR/2609-012", Remark2: "SERVICE INSPECTION",
      SalesExemptionExpiryDate: "2026-09-20", TransferTo: "ASSR/2609-012", DebtorName: "Wendy", Phone1: "60127712155",
      SalesLocation: "KL", SalesAgent: "LUCAS", Region: "WEST", Status: "PENDING", Ready: false,
      DocDate: "2026-09-10", Ref: "REF012-INSPECTION", SOUDF_BRANDING: "INSPECTION", SOUDF_ToPONo: "PO-012",
      InvAddr1: "12 Jalan Satu", InvAddr4: "Selangor", Total: 0, SOUDF_BALANCE: 0, LastModified: ASSR.last_modified_text,
    });
    expect(by.PICKUP).toMatchObject({ DocNo: "SO-2609-012-PICKUP", Remark2: "SERVICE PICKUP", SalesExemptionExpiryDate: "2026-09-21", TransferTo: "ASSR/2609-012", DocDate: "2026-09-10", Ref: "REF012-PICKUP", SOUDF_BRANDING: "PICKUP", SOUDF_ToPONo: "PO-012" });
    expect(by.DELIVERY).toMatchObject({ DocNo: "SO-2609-012-SERVICE", Remark2: "SERVICE DELIVERY", SalesExemptionExpiryDate: "2026-09-25", TransferTo: "ASSR/2609-012", DocDate: "2026-09-10", Ref: "REF012-SERVICE", SOUDF_BRANDING: "SERVICE", SOUDF_ToPONo: "PO-012" });
  });

  test("the own-team gate is per leg: supplier / 3PL / unconfirmed or a missing date emits nothing", () => {
    // Every leg supplier-driven → nothing, even with all dates set.
    expect(toAssrLegRecords({ ...ASSR, inspection_by: "supplier", pickup_by: "supplier", delivery_by: "supplier" })).toEqual([]);
    // Not-yet-confirmed (null markers) → nothing.
    expect(toAssrLegRecords({ ...ASSR, inspection_by: null, pickup_by: null, delivery_by: null })).toEqual([]);
    // Own-team but no date → nothing (the date is what the team schedules against).
    expect(toAssrLegRecords({ ...ASSR, inspection_visit_at: null, pickup_by: null, delivery_by: null })).toEqual([]);
    // Only own-team pickup set → exactly the PICKUP leg.
    expect(toAssrLegRecords({ ...ASSR, inspection_by: null, delivery_by: null }).map((l) => l.Kind)).toEqual(["PICKUP"]);
  });

  test("BUG-95: once the item is back (Item Ready / Pending Delivery/Service), only the delivery-back leg is sent", () => {
    for (const stage of ["pending_item_ready", "pending_delivery_service"]) {
      expect(toAssrLegRecords({ ...ASSR, stage }).map((l) => l.DocNo)).toEqual(["SO-2609-012-SERVICE"]);
    }
    expect(toAssrLegRecords({ ...ASSR, stage: "pending_delivery_service", delivery_by: null })).toEqual([]);
    for (const stage of ["under_verification", "pending_solution", "pending_supplier_pickup", null]) {
      expect(toAssrLegRecords({ ...ASSR, stage }).map((l) => l.Kind)).toEqual(["INSPECT", "PICKUP", "DELIVERY"]);
    }
  });

  test("a Singapore address routes the legs to SG", () => {
    expect(toAssrLegRecords({ ...ASSR, addr3: "SINGAPORE 408600" })[0]!.Region).toBe("SG");
  });

  test("a case with its whole address in line 1 takes the order's postcode / city / state for lines 3 / 4", () => {
    const row = { ...ASSR, addr1: "No. 5, Jalan SS2/12, Petaling Jaya, 47300, Selangor", addr2: null, addr3: null, addr4: null,
      so_postcode: "47300", so_city: "Petaling Jaya", so_state: "Selangor" };
    expect(toAssrLegRecords(row)[0]).toMatchObject({ InvAddr3: "47300 Petaling Jaya", InvAddr4: "Selangor" });
  });

  test("the order's town never overrides the case's own lines, nor fills when the case names another postcode", () => {
    const own = { ...ASSR, addr3: "50450 Kuala Lumpur", addr4: "Wilayah Persekutuan", so_postcode: "47300", so_city: "Petaling Jaya", so_state: "Selangor" };
    expect(toAssrLegRecords(own)[0]).toMatchObject({ InvAddr3: "50450 Kuala Lumpur" });
    const elsewhere = { ...ASSR, addr1: "8 Jalan Ampang, 50450", addr3: null, addr4: null, so_postcode: "47300", so_city: "Petaling Jaya", so_state: "Selangor" };
    expect(toAssrLegRecords(elsewhere)[0]).toMatchObject({ InvAddr3: null, InvAddr4: null });
  });

  test("a case with its own postcode / city / state prints like an SO and never names a part twice", () => {
    const row = { ...ASSR, addr1: "1-G-9 Halaman Teratai", addr2: "Lebuh Nipah 2", addr3: null, addr4: null,
      case_postcode: "11900", case_city: "Bayan Lepas", case_state: "Pulau Pinang", so_postcode: "47300", so_city: "Petaling Jaya", so_state: "Selangor" };
    expect(toAssrLegRecords(row)[0]).toMatchObject({ InvAddr1: "1-G-9 Halaman Teratai", InvAddr2: "Lebuh Nipah 2", InvAddr3: "11900 Bayan Lepas", InvAddr4: "Penang" });
    const old = { ...row, addr2: "Lebuh Nipah 2", addr3: "11900 Bayan Lepas" };
    expect(toAssrLegRecords(old)[0]).toMatchObject({ InvAddr3: "11900 Bayan Lepas", InvAddr4: "Penang" });
  });

  test("a leg whose linked order is in Singapore routes to SG even when address line 3 lacks the word", () => {
    const legs = toAssrLegRecords({ ...ASSR, location: "KL", addr3: "600314 Jurong East", customer_country: "Singapore" });
    expect(legs.map((l) => l.Region)).toEqual(["SG", "SG", "SG"]);
    expect(toAssrLegRecords({ ...ASSR, location: "KL", addr3: "600314 Jurong East" })[0]!.Region).toBe("WEST");
  });
});

describe("GET /assr-legs", () => {
  test("wrong key 401, bad since 400 — both before any case is read", async () => {
    const bad = fakeDb(() => []);
    expect((await app.request("/assr-legs", { headers: { "X-Intake-Key": "wrong" } }, env(bad.db))).status).toBe(401);
    expect(bad.seen).toHaveLength(0);
    expect((await app.request("/assr-legs?since=last%20week", { headers: { "X-Intake-Key": KEY } }, env(bad.db))).status).toBe(400);
    expect(bad.seen.filter((s) => /FROM assr_cases/.test(s.sql))).toHaveLength(0);
  });

  test("every company's cases (Service Cases are not split by company), own-team gated, expanded to legs, paged by case", async () => {
    const { db, seen } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM assr_cases/.test(sql)) return [ASSR];
      return [];
    });
    const res = await app.request("/assr-legs?since=2026-09-01%2000:00:00&limit=100", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.cases).toBe(1);
    expect(body.count).toBe(3);
    expect(body.records.map((r: any) => r.DocNo)).toEqual(["SO-2609-012-INSPECTION", "SO-2609-012-PICKUP", "SO-2609-012-SERVICE"]);
    expect(body.next_since).toBe(ASSR.last_modified_text);
    expect(body.has_more).toBe(false);
    const feed = seen.find((s) => /FROM assr_cases/.test(s.sql))!;
    expect(feed.binds).toEqual(["2026-09-01 00:00:00", 100]);
    expect(feed.sql).not.toMatch(/company_id/);
    expect(feed.sql).toContain("closed_at IS NULL");
    expect(feed.sql).toContain("archived_at IS NULL");
    expect(feed.sql).toMatch(/inspection_by\s*=\s*'own'/);
    expect(feed.sql).toMatch(/pickup_by\s*=\s*'customer'/);
    expect(feed.sql).toMatch(/delivery_by\s*=\s*'own'/);
  });

  test("has_more is measured in cases: a full case page asks the sheet to come back", async () => {
    const { db } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM assr_cases/.test(sql)) return [ASSR];
      return [];
    });
    const res = await app.request("/assr-legs?since=2026-09-01%2000:00:00&limit=1", { headers: { "X-Intake-Key": KEY } }, env(db));
    const body = (await res.json()) as any;
    expect(body.cases).toBe(1);
    expect(body.has_more).toBe(true);
  });

  test("a failed read is 502, not an empty page that would advance the checkpoint over unseen cases", async () => {
    const { db } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM assr_cases/.test(sql)) throw new Error("connection reset");
      return [];
    });
    expect((await app.request("/assr-legs", { headers: { "X-Intake-Key": KEY } }, env(db))).status).toBe(502);
  });
});

/* East-Malaysia transporter feed (owner 2026-11-19): ESB / BS are fed from the
 * ERP directly. One list of two kinds — East SO rows (Ready-gated appends) and
 * East own-team ASSR legs — with non-East rows dropped on Region. */
describe("GET /em-transporter", () => {
  const east1: FeedHeadRow = { ...HEAD, doc_no: "HC-SO-E1", linked_ac_docno: "SO-E1", sales_location: "SRW WAREHOUSE", remark2: "READY", address3: "93050 Kuching", address4: "Sarawak", customer_state: "Sarawak", customer_country: null };
  const east2: FeedHeadRow = { ...HEAD, doc_no: "HC-SO-E2", linked_ac_docno: "SO-E2", sales_location: "SBH WAREHOUSE", remark2: null, address3: "88000 Kota Kinabalu", address4: "Sabah", customer_state: "Sabah", customer_country: null };
  const sg: FeedHeadRow = { ...HEAD, doc_no: "HC-SO-SG", linked_ac_docno: "SO-SG", sales_location: "SRW WAREHOUSE", remark2: "READY", address3: "SINGAPORE 123456", address4: null, customer_state: null, customer_country: null };
  const eastCase: AssrFeedRow = { ...ASSR, assr_no: "ASSR/2611-E1", doc_no: "SO-E-SVC", location: "SBH WAREHOUSE", addr3: "88000 Kota Kinabalu", addr4: "Sabah", inspection_by: null, pickup_by: null, delivery_by: "own", do_date: "2026-10-10", stage: "pending_delivery_service" };
  const westCase: AssrFeedRow = { ...ASSR, assr_no: "ASSR/2611-W1", doc_no: "SO-W-SVC", location: "KL WAREHOUSE", addr3: "50000 Kuala Lumpur", addr4: "Wilayah Persekutuan", inspection_by: null, pickup_by: null, delivery_by: "own", do_date: "2026-10-11", stage: "pending_delivery_service" };

  const answer = (sql: string) => {
    if (/FROM companies/i.test(sql)) return { id: HOUZS };
    if (/FROM scm\.mfg_sales_orders so/.test(sql)) return [east1, east2, sg];
    if (/mfg_sales_order_items WHERE doc_no IN/.test(sql)) return [];
    if (/FROM assr_cases/.test(sql)) return [eastCase, westCase];
    return [];
  };

  test("a wrong key is 401 before anything is read", async () => {
    const { db, seen } = fakeDb(() => []);
    expect((await app.request("/em-transporter", { headers: { "X-Intake-Key": "wrong" } }, env(db))).status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  test("East SO rows (Ready → Appendable) + East own-team legs; a Singapore-addressed SRW order and a West leg are dropped", async () => {
    const { db, seen } = fakeDb(answer);
    const res = await app.request("/em-transporter", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.so).toBe(2); // east1, east2 — sg is Region SG
    expect(body.legs).toBe(1); // the East leg only — westCase is Region WEST
    expect(body.count).toBe(3);

    const byDoc = Object.fromEntries(body.records.map((r: any) => [r.DocNo, r]));
    expect(byDoc["SO-E1"]).toMatchObject({ Region: "EAST", Appendable: true, Kind: null, Ready: true });
    expect(byDoc["SO-E2"]).toMatchObject({ Region: "EAST", Appendable: false, Ready: false });
    expect(byDoc["SO-SG"]).toBeUndefined();
    expect(byDoc["SO-E-SVC-SERVICE"]).toMatchObject({ Region: "EAST", Appendable: true, Kind: "DELIVERY" });
    expect(byDoc["SO-W-SVC-SERVICE"]).toBeUndefined();

    // The SO feed is company-scoped and East-filtered; the ASSR feed reads full
    // state from the epoch and is NOT company-scoped (owner ruling).
    const soFeed = seen.find((s) => /FROM scm\.mfg_sales_orders so/.test(s.sql))!;
    expect(soFeed.binds).toEqual([HOUZS]);
    expect(soFeed.sql).toContain("so.company_id = ?1");
    expect(soFeed.sql).toMatch(/SRW WAREHOUSE/);
    expect(soFeed.sql).toMatch(/SBH WAREHOUSE/);
    const assrFeed = seen.find((s) => /FROM assr_cases/.test(s.sql))!;
    expect(assrFeed.binds).toEqual([FEED_EPOCH, FEED_MAX_LIMIT]);
  });

  test("a failed ASSR read is 502, not a half list that silently loses the service legs", async () => {
    const { db } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM scm\.mfg_sales_orders so/.test(sql)) return [east1];
      if (/mfg_sales_order_items WHERE doc_no IN/.test(sql)) return [];
      if (/FROM assr_cases/.test(sql)) throw new Error("connection reset");
      return [];
    });
    expect((await app.request("/em-transporter", { headers: { "X-Intake-Key": KEY } }, env(db))).status).toBe(502);
  });
});

describe("POST /em-transporter-updates — the sheets' edits write back to the ERP", () => {
  const bodyOf = (updates: unknown[]) => ({ method: "POST", headers: { "X-Intake-Key": KEY, "content-type": "application/json" }, body: JSON.stringify({ updates }) });

  test("a wrong key is 401 before anything is read", async () => {
    const { db, seen } = fakeDb(() => []);
    const res = await app.request("/em-transporter-updates", { method: "POST", headers: { "X-Intake-Key": "wrong", "content-type": "application/json" }, body: "{}" }, env(db));
    expect(res.status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  test("present fields are bound in column order (dates normalised), company is last, and misses are reported", async () => {
    const { db, seen } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/UPDATE scm\.delivery_orders/.test(sql)) return [{ sheet_doc_no: "SO-WB-1", so_doc_no: "HC-SO-WB-1" }];
      return [];
    });
    const res = await app.request("/em-transporter-updates", bodyOf([
      { DocNo: "SO-WB-1", emDeliveryStatus: "TO BRIGHTSUN", consignmentNo: "C1", bsDeliveryDate: "2026/11/01" },
      { DocNo: "SO-WB-2" }, // no live DO on the ERP side -> not in the RETURNING
    ]), env(db));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.updated).toBe(1);
    expect(body.not_updated).toEqual(["SO-WB-2"]);

    const wb = seen.find((s) => /UPDATE scm\.delivery_orders/.test(s.sql))!;
    // Row 1: DocNo, then the 9 EM_WRITEBACK_COLS values in order (blank -> null,
    // bsDeliveryDate normalised yyyy/mm/dd -> yyyy-mm-dd).
    expect(wb.binds.slice(0, 10)).toEqual(["SO-WB-1", "TO BRIGHTSUN", "C1", null, null, null, null, null, "2026-11-01", null]);
    // Row 2: all nine blank.
    expect(wb.binds.slice(10, 20)).toEqual(["SO-WB-2", null, null, null, null, null, null, null, null, null]);
    expect(wb.binds[wb.binds.length - 1]).toBe(HOUZS); // company_id last
  });

  test("an empty / malformed body is 400, never a write", async () => {
    const { db, seen } = fakeDb((sql) => (/FROM companies/i.test(sql) ? { id: HOUZS } : []));
    expect((await app.request("/em-transporter-updates", bodyOf([]), env(db))).status).toBe(400);
    expect((await app.request("/em-transporter-updates", { method: "POST", headers: { "X-Intake-Key": KEY, "content-type": "application/json" }, body: JSON.stringify({ foo: 1 }) }, env(db))).status).toBe(400);
    expect(seen.filter((s) => /UPDATE scm\.delivery_orders/.test(s.sql))).toHaveLength(0);
  });
});

/* Usage counters (owner 2026-09-24): the ERP's own count of how often the
 * sheet calls each endpoint and how much it carries, because the sheet's log
 * counts SCRIPT RUNS (one run = several requests) and a script that stops
 * logging vanishes from it while still running. */
describe("scm.sheet_sync_usage — the endpoint counter", () => {
  const usageOf = (seen: Recorded[]) => seen.filter((s) => /sheet_sync_usage/.test(s.sql));

  test("one upsert per authenticated call, labelled by route PATTERN, carrying the record count", async () => {
    const { db, seen } = fakeDb((sql) => {
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM scm\.mfg_sales_orders so/.test(sql)) return [HEAD];
      return [];
    });
    const res = await app.request(
      "/so-since?since=2026-09-15%2000:00:00&limit=300",
      { headers: { "X-Intake-Key": KEY } },
      env(db),
    );
    expect(res.status).toBe(200);
    const usage = usageOf(seen);
    expect(usage).toHaveLength(1);
    // The pattern, never the URL: `since` is a timestamp and /feed-by-docnos
    // carries order numbers, and this row is kept forever.
    expect(usage[0]!.binds[0]).toBe("GET /api/delivery-sheet/so-since");
    expect(usage[0]!.binds[1]).toBe(1); // rows_out = the one record served
    expect(usage[0]!.binds[2]).toBe(0); // errors
    expect(usage[0]!.sql).toContain("Asia/Kuala_Lumpur");
    expect(usage[0]!.sql).toContain("ON CONFLICT (endpoint, day)");
  });

  test("a wrong key counts NOTHING — an unauthenticated caller must never reach the database", async () => {
    const { db, seen } = fakeDb(() => []);
    const res = await app.request("/so-since", { headers: { "X-Intake-Key": "wrong" } }, env(db));
    expect(res.status).toBe(401);
    expect(usageOf(seen)).toHaveLength(0);
  });

  test("an authenticated refusal is counted as an error, with no rows", async () => {
    const { db, seen } = fakeDb(() => []);
    const res = await app.request("/ready-open?from=yesterday", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(400);
    const usage = usageOf(seen);
    expect(usage).toHaveLength(1);
    expect(usage[0]!.binds).toEqual(["GET /api/delivery-sheet/ready-open", 0, 1]);
  });

  test("a counter failure can never fail the sync", async () => {
    const { db } = fakeDb((sql) => {
      if (/sheet_sync_usage/.test(sql)) throw new Error("counter table missing");
      if (/FROM companies/i.test(sql)) return { id: HOUZS };
      if (/FROM scm\.mfg_sales_orders so/.test(sql)) return [HEAD];
      return [];
    });
    const res = await app.request("/so-since?since=2026-09-15%2000:00:00", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).count).toBe(1);
  });
});

/* BUG-54: ASSR/2608-064 had inspection 'own' but no visit date, so /assr-legs
 * never re-sent it and a phone corrected in the ERP stayed stale on the sheet
 * row the sheet's own linkage had made. /assr-contacts carries every open case. */
describe("GET /assr-contacts", () => {
  const UNDATED: AssrFeedRow = { ...ASSR, phone: "+60 1111888517", inspection_visit_at: null, pickup_by: null, customer_pickup_at: null, delivery_by: null, do_date: null };

  test("a case with no own-team dated leg still sends its contact cells, keyed for every leg row it could own", () => {
    expect(toAssrLegRecords(UNDATED)).toEqual([]);
    expect(toAssrContactRecord(UNDATED)).toEqual({
      AssrNo: "ASSR/2609-012",
      Keys: ["SO-2609-012-INSPECTION", "SO-2609-012-PICKUP", "SO-2609-012-SERVICE"],
      DebtorName: "Wendy",
      Phone1: "+60 1111888517",
      InvAddr1: "12 Jalan Satu",
      InvAddr2: "Taman Dua",
      InvAddr3: null,
      InvAddr4: "Selangor",
      LastModified: ASSR.last_modified_text,
    });
  });

  test("wrong key 401 before any read; the feed is open cases only, with no own-team gate", async () => {
    const bad = fakeDb(() => []);
    expect((await app.request("/assr-contacts", { headers: { "X-Intake-Key": "wrong" } }, env(bad.db))).status).toBe(401);
    expect(bad.seen).toHaveLength(0);

    const { db, seen } = fakeDb((sql) => (/FROM assr_cases/.test(sql) ? [UNDATED] : []));
    const res = await app.request("/assr-contacts?since=2026-09-01%2000:00:00&limit=100", { headers: { "X-Intake-Key": KEY } }, env(db));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.cases).toBe(1);
    expect(body.records.map((r: any) => r.Phone1)).toEqual(["+60 1111888517"]);
    expect(body.next_since).toBe(ASSR.last_modified_text);
    const feed = seen.find((s) => /FROM assr_cases/.test(s.sql))!;
    expect(feed.binds).toEqual(["2026-09-01 00:00:00", 100]);
    expect(feed.sql).toContain("closed_at IS NULL");
    expect(feed.sql).toContain("archived_at IS NULL");
    expect(feed.sql).not.toMatch(/inspection_by\s*=/);
  });
});

describe("salesLocationRegion — raw sales_location, book spelling mapped first", () => {
  test("a raw East warehouse name reads as EAST (the EM message gate's bug)", () => {
    // sheetRegion alone only knows the CODE, so the warehouse name is null...
    expect(sheetRegion("SBH WAREHOUSE", null, "Malaysia")).toBeNull();
    expect(sheetRegion("SRW WAREHOUSE", null, "Malaysia")).toBeNull();
    // ...salesLocationRegion maps "SBH WAREHOUSE" -> "SBH" first, so it is EAST.
    expect(salesLocationRegion("SBH WAREHOUSE", null, "Malaysia")).toBe("EAST");
    expect(salesLocationRegion("SRW WAREHOUSE", null, "Malaysia")).toBe("EAST");
  });
  test("West warehouses stay WEST; Singapore wins off country / addr3", () => {
    expect(salesLocationRegion("KL WAREHOUSE", null, "Malaysia")).toBe("WEST");
    expect(salesLocationRegion("PG WAREHOUSE", null, "Malaysia")).toBe("WEST");
    expect(salesLocationRegion("SBH WAREHOUSE", null, "Singapore")).toBe("SG");
    expect(salesLocationRegion("SBH WAREHOUSE", "600314 SINGAPORE", "Malaysia")).toBe("SG");
  });
});
