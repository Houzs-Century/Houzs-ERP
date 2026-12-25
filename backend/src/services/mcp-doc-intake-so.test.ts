import { describe, expect, it } from "vitest";
import type { DocRead } from "./mcp-get-document";
import { matchRoute } from "./mcp-route-catalog";
import { bodyRefusal, type RouteOut, type RouteWriteRequest } from "./mcp-route-writes";
import { DEBTOR_SEARCH_CAP, draftFromCustomerPo, proposeFromDocument, salesOrderRequest } from "./mcp-doc-intake";

const DEBTORS = [
  { debtor_code: "ZZD-001", debtor_name: "ZZTEST Living Sdn Bhd", phone: "0120000001" },
  { debtor_code: "ZZD-001", debtor_name: "ZZTEST Living Sdn Bhd", phone: "0120000001" },
  { debtor_code: "ZZD-002", debtor_name: "ZZTEST Livingstone Trading", phone: "0120000002" },
  { debtor_code: "ZZD-003", debtor_name: "ZZTEST Nophone Home", phone: "" },
];
const PRODUCTS = [
  { code: "ZZ-SOFA-3S", name: "ZZTEST sofa 3 seater", category: "SOFA" },
  { code: "ZZ-SOFA-3S-L", name: "ZZTEST sofa 3 seater left", category: "SOFA" },
  { code: "ZZ-BED-Q", name: "ZZTEST bed queen", category: "" },
];

type Debtor = { debtor_code: string; debtor_name: string; phone: string };
const reader = (opts: { debtors?: number; products?: number; list?: Debtor[]; truncated?: boolean } = {}) => {
  const calls: Array<[string, unknown]> = [];
  const read = async (path: string, query?: Record<string, unknown>): Promise<DocRead> => {
    calls.push([path, query]);
    if (path === "/api/scm/mfg-sales-orders/debtors/search") {
      if (opts.debtors && opts.debtors !== 200) return { ok: false, status: opts.debtors, message: "no", note: "" };
      const q = String(query?.q ?? "").toLowerCase();
      const all = (opts.list ?? DEBTORS).filter((d) => d.debtor_name.toLowerCase().includes(q) || d.debtor_code.toLowerCase().includes(q));
      return { ok: true, status: 200, value: { debtors: all.slice(0, DEBTOR_SEARCH_CAP), ...(opts.truncated ? { truncated: true } : {}) } };
    }
    if (path === "/api/scm/mfg-products") {
      if (opts.products && opts.products !== 200) return { ok: false, status: opts.products, message: "no", note: "" };
      const q = String(query?.search ?? "").toLowerCase();
      return { ok: true, status: 200, value: { products: PRODUCTS.filter((p) => p.code.toLowerCase().includes(q)) } };
    }
    return { ok: false, status: 404, message: "not found", note: "" };
  };
  return { read, calls };
};

const ARGS = { kind: "customer_po", party: "ZZTEST LIVING SDN. BHD.", document_no: "ZZTEST-CPO-9", date: "2026-12-10", delivery_date: "2026-12-30", lines: [{ code: "zz-sofa-3s", description: "3 seater", qty: 2 }, { code: "ZZ-BED-Q", qty: 1 }] };

describe("customer PO -> DRAFT sales order", () => {
  it("matches one customer by whole words and every product by its exact code", async () => {
    const { read } = reader();
    const r = await draftFromCustomerPo(read, ARGS);
    if (!r.ok) throw new Error(r.error);
    expect(r.draft.unmatched).toEqual([]);
    expect(r.draft.ready).toBe(true);
    expect(r.draft.customer.matched).toEqual({ debtorCode: "ZZD-001", name: "ZZTEST Living Sdn Bhd", phone: "0120000001" });
    expect(r.draft.lines.map((l) => l.matched)).toEqual([
      { itemCode: "ZZ-SOFA-3S", name: "ZZTEST sofa 3 seater", itemGroup: "sofa" },
      { itemCode: "ZZ-BED-Q", name: "ZZTEST bed queen", itemGroup: "others" },
    ]);
  });

  it("the customer code matches too; a name that fits two customers does not", async () => {
    const { read } = reader();
    const byCode = await draftFromCustomerPo(read, { ...ARGS, party: "zzd-002" });
    expect(byCode.ok && byCode.draft.customer.matched?.debtorCode).toBe("ZZD-002");
    const sent = await draftFromCustomerPo(read, { ...ARGS, party: "ZZTEST", customer_code: "ZZD-001" });
    expect(sent.ok && sent.draft.customer.matched?.debtorCode).toBe("ZZD-001");
    const wrong = await draftFromCustomerPo(read, { ...ARGS, customer_code: "ZZD-404" });
    expect(wrong.ok && wrong.draft.unmatched.join(" ")).toMatch(/customer code ZZD-404 is not on any sales order/);
    const two = await draftFromCustomerPo(read, { ...ARGS, party: "ZZTEST" });
    expect(two.ok && two.draft.ready).toBe(false);
    expect(two.ok && two.draft.unmatched.join(" ")).toMatch(/more than one customer/);
  });

  it("a stray substring is not a customer, and a customer with no phone is listed", async () => {
    const { read } = reader();
    const stray = await draftFromCustomerPo(read, { ...ARGS, party: "Livin" });
    expect(stray.ok && stray.draft.unmatched.join(" ")).toMatch(/is not a customer/);
    const nophone = await draftFromCustomerPo(read, { ...ARGS, party: "ZZTEST Nophone Home" });
    expect(nophone.ok && nophone.draft.unmatched.join(" ")).toMatch(/no phone number/);
  });

  it("a full search page is never taken as a unique name: same-name customers beyond the cap propose nothing", async () => {
    const list: Debtor[] = [{ debtor_code: "ZZD-T00", debtor_name: "ZZTEST Tan Furniture", phone: "0120000100" }, ...Array.from({ length: DEBTOR_SEARCH_CAP + 5 }, (_, i) => ({ debtor_code: `ZZD-T${i + 1}`, debtor_name: `ZZTEST Tan Furnitures ${i + 1}`, phone: "0120000101" }))];
    const sent: RouteWriteRequest[] = [];
    const propose = async (req: RouteWriteRequest): Promise<RouteOut> => {
      sent.push(req);
      return { text: "proposed", isError: false, status: 200, note: "pending", target: "SO" } as RouteOut;
    };
    const out = await proposeFromDocument({ read: reader({ list }).read, propose, company: null }, { ...ARGS, party: "ZZTEST Tan Furniture" });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/too many customers are named like/);
    expect(sent).toEqual([]);
    const truncated = await draftFromCustomerPo(reader({ list: list.slice(0, 1), truncated: true }).read, { ...ARGS, party: "ZZTEST Tan Furniture" });
    expect(truncated.ok && truncated.draft.unmatched.join(" ")).toMatch(/too many customers/);
    const outTruncated = await proposeFromDocument({ read: reader({ list: list.slice(0, 1), truncated: true }).read, propose, company: null }, { ...ARGS, party: "ZZTEST Tan Furniture" });
    expect(outTruncated.isError).toBe(true);
    expect(sent).toEqual([]);
    const fits = await draftFromCustomerPo(reader({ list: list.slice(0, 3) }).read, { ...ARGS, party: "ZZTEST Tan Furniture" });
    expect(fits.ok && fits.draft.customer.matched?.debtorCode).toBe("ZZD-T00");
  });

  it("a same-name customer the phrase search misses (punctuation between the words) is still found by the longest word", async () => {
    const list: Debtor[] = [
      { debtor_code: "ZZD-TF01", debtor_name: "ZZTEST Tan Furniture", phone: "0120000301" },
      { debtor_code: "ZZD-TF02", debtor_name: "ZZTEST Tan-Furniture Sdn. Bhd.", phone: "0120000302" },
    ];
    const { read, calls } = reader({ list });
    const sent: RouteWriteRequest[] = [];
    const propose = async (req: RouteWriteRequest): Promise<RouteOut> => {
      sent.push(req);
      return { text: "proposed", isError: false, status: 200, note: "pending", target: "SO" } as RouteOut;
    };
    const out = await proposeFromDocument({ read, propose, company: null }, { ...ARGS, party: "ZZTEST Tan Furniture" });
    expect(calls.filter(([p]) => p === "/api/scm/mfg-sales-orders/debtors/search").map(([, q]) => (q as { q: string }).q)).toEqual(["ZZTEST Tan Furniture", "zztest tan furniture", "furniture"]);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/more than one customer/);
    expect(out.text).toMatch(/ZZD-TF02/);
    expect(sent).toEqual([]);
  });

  it("a full page on the longest-word search is refused too", async () => {
    const list: Debtor[] = [{ debtor_code: "ZZD-TF01", debtor_name: "ZZTEST Tan Furniture", phone: "0120000301" }, ...Array.from({ length: 30 }, (_, i) => ({ debtor_code: `ZZD-F${i}`, debtor_name: `ZZTEST Furniture Hub ${i}`, phone: "0120000303" }))];
    const r = await draftFromCustomerPo(reader({ list }).read, { ...ARGS, party: "ZZTEST Tan Furniture" });
    expect(r.ok && r.draft.unmatched.join(" ")).toMatch(/too many customers/);
  });

  it("a customer without a code is never matched by name (walk-ins of the same name are merged by the search)", async () => {
    const list: Debtor[] = [{ debtor_code: "", debtor_name: "ZZTEST Tan Ah Kow", phone: "0120000200" }];
    const r = await draftFromCustomerPo(reader({ list }).read, { ...ARGS, party: "ZZTEST Tan Ah Kow" });
    if (!r.ok) throw new Error(r.error);
    expect(r.draft.ready).toBe(false);
    expect(r.draft.customer.matched).toBeNull();
    expect(r.draft.unmatched.join(" ")).toMatch(/no customer code/);
  });

  it("lists every line that is not an exact active code, has no code, or no whole quantity", async () => {
    const { read } = reader();
    const r = await draftFromCustomerPo(read, { ...ARGS, lines: [{ code: "ZZ-SOFA", qty: 1 }, { description: "a bed", qty: 1 }, { code: "ZZ-BED-Q", qty: 1.5 }, { code: "ZZ-BED-Q", qty: 1 }] });
    if (!r.ok) throw new Error(r.error);
    expect(r.draft.ready).toBe(false);
    expect(r.draft.unmatched).toEqual([
      "line 1: ZZ-SOFA is not an active product code",
      'line 2: no product code read for "a bed"; a customer PO line is matched by our product code only',
      "line 3: no readable whole quantity",
    ]);
  });

  it("a read the person may not make is listed, not guessed", async () => {
    const r = await draftFromCustomerPo(reader({ debtors: 403, products: 403 }).read, ARGS);
    if (!r.ok) throw new Error(r.error);
    expect(r.draft.unmatched[0]).toMatch(/don't have access to sales orders/);
    expect(r.draft.unmatched.filter((u) => /don't have access to products/.test(u))).toHaveLength(2);
  });

  it("bad dates and empty lines are refused before any read", async () => {
    const { read, calls } = reader();
    expect((await draftFromCustomerPo(read, { ...ARGS, delivery_date: "2026-02-31" })).ok).toBe(false);
    expect((await draftFromCustomerPo(read, { ...ARGS, lines: [] })).ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("the request is a DRAFT, high tier, with no price, discount or salesperson, and passes the SO create fence", async () => {
    const r = await draftFromCustomerPo(reader().read, ARGS);
    if (!r.ok) throw new Error(r.error);
    const req = salesOrderRequest(r.draft, "HOUZS");
    expect(req.minTier).toBe("high");
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/api/scm/mfg-sales-orders");
    expect(req.body).toEqual({
      asDraft: true,
      customerName: "ZZTEST Living Sdn Bhd",
      phone: "0120000001",
      debtorCode: "ZZD-001",
      customerSoNo: "ZZTEST-CPO-9",
      soDate: "2026-12-10",
      customerDeliveryDate: "2026-12-30",
      note: "Drafted from customer PO ZZTEST-CPO-9 by the AI Connector",
      items: [
        { itemCode: "ZZ-SOFA-3S", itemGroup: "sofa", qty: 2 },
        { itemCode: "ZZ-BED-Q", itemGroup: "others", qty: 1 },
      ],
    });
    expect(JSON.stringify(req.body)).not.toMatch(/price|discount|salesperson/i);
    const route = matchRoute("POST", "/api/scm/mfg-sales-orders")?.route;
    if (!route) throw new Error("SO create is not catalogued");
    expect(bodyRefusal(route, req.body as Record<string, unknown>)).toBeNull();
    expect(req.title).toMatch(/DRAFT sales order from customer PO ZZTEST-CPO-9 of ZZTEST Living Sdn Bhd: 2 line\(s\), priced by the ERP/);
  });

  it("proposes only when everything matched", async () => {
    const sent: RouteWriteRequest[] = [];
    const propose = async (req: RouteWriteRequest): Promise<RouteOut> => {
      sent.push(req);
      return { text: "proposed", isError: false, status: 200, note: "pending", target: "SO" } as RouteOut;
    };
    const bad = await proposeFromDocument({ read: reader().read, propose, company: null }, { ...ARGS, party: "Nobody ZZTEST Unknown" });
    expect(bad.isError).toBe(true);
    expect(bad.status).toBe(422);
    expect(sent).toEqual([]);
    const ok = await proposeFromDocument({ read: reader().read, propose, company: null }, ARGS);
    expect(ok.isError).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.minTier).toBe("high");
  });
});
