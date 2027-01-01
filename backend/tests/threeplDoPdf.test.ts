import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Env } from "../src/types";
import type { Db, Row } from "../src/services/threepl/db";
import { fakeSb } from "../src/scm/lib/fake-postgrest";
import { pdfText } from "./pdfText";

let sb: ReturnType<typeof fakeSb>;
let tdb: Db;
vi.mock("../src/db/supabase", async (real) => ({ ...(await real<object>()), getSupabaseService: () => sb }));
vi.mock("../src/services/threepl/db", async (real) => ({ ...(await real<object>()), dbFor: () => tdb }));

const portal = (await import("../src/routes/threeplPortal")).default;

const PUBLIC = resolve(dirname(fileURLToPath(import.meta.url)), "../../frontend/public");
const CARRIERS: Record<string, { threeplId: string; companyId: number }> = {
  "north-token": { threeplId: "t-north", companyId: 1 },
  "south-token": { threeplId: "t-south", companyId: 1 },
  "sister-token": { threeplId: "t-sister", companyId: 2 },
};
const NORTH = "00000000-0000-4000-8000-000000000001";
const SOUTH = "00000000-0000-4000-8000-000000000002";
const SISTER = "00000000-0000-4000-8000-000000000003";
const FLEET = [
  { key: NORTH, threeplId: "t-north", companyId: 1, no: "DO-TEST-1", customer: "Test Customer One" },
  { key: SOUTH, threeplId: "t-south", companyId: 1, no: "DO-TEST-2", customer: "Test Customer Two" },
  { key: SISTER, threeplId: "t-sister", companyId: 2, no: "DO-TEST-3", customer: "Test Customer Three" },
];

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function portalDb(): Promise<Db> {
  const people = new Map(await Promise.all(Object.entries(CARRIERS).map(async ([token, w]) => [await sha256(token), w] as const)));
  const db: Db = {
    async query<T extends Row = Row>(text: string, params: unknown[] = []): Promise<T[]> {
      if (text.includes("FROM scm.threepl_sessions ses")) {
        const who = people.get(String(params[0]));
        return (who ? [{ id: 7, name: "Test Person", email: "person@example.com", company_id: who.companyId, threepl_id: who.threeplId, threepl_name: "Test Transport", stale: false }] : []) as unknown as T[];
      }
      if (text.includes("FROM companies")) {
        const code = params[0] === 1 ? "HOUZS" : params[0] === 2 ? "2990" : null;
        return (code ? [{ code }] : []) as unknown as T[];
      }
      if (text.includes("FROM scm.delivery_orders d")) {
        return FLEET.filter((d) => d.threeplId === params[0] && d.companyId === params[1])
          .map((d) => ({ key: d.key, so_doc_no: "SO-TEST-1", do_number: d.no, debtor_name: d.customer, status: "LOADED" })) as unknown as T[];
      }
      return [];
    },
    tx: (fn) => fn(db),
  };
  return db;
}

const env = {
  PUBLIC_APP_URL: "https://erp.example.test",
  DB: {
    prepare: (sql: string) => {
      const q = {
        bind: () => q,
        all: async () => ({ results: sql.includes("FROM companies") ? [{ id: 1, code: "HOUZS" }, { id: 2, code: "2990" }] : [] }),
        first: async () => null,
      };
      return q;
    },
  },
} as unknown as Env;

const ask = (key: string, token: string | null) =>
  portal.request(`/deliveries/${key}/pdf`, token ? { headers: { Authorization: `Bearer ${token}` } } : {}, env);

beforeEach(async () => {
  tdb = await portalDb();
  sb = fakeSb({
    delivery_orders: FLEET.map((d) => ({
      id: d.key, company_id: d.companyId, do_number: d.no, so_doc_no: "SO-TEST-1", debtor_name: d.customer, status: "LOADED",
      do_date: "2026-12-20", address1: "1 Example Road", city: "Example Town", phone: "0100000000", salesperson_id: "staff-1",
      local_total_sen: 987654, qr_token: "a".repeat(64),
    })),
    delivery_order_items: FLEET.map((d) => ({
      id: `line-${d.key}`, delivery_order_id: d.key, company_id: d.companyId, item_code: "SOFA-TEST", description: "Test sofa", qty: 2,
      uom: "PCS", m3_milli: 1500, unit_price_sen: 123456, line_total_sen: 246912, unit_cost_sen: 54321, photo_urls: [], variants: null, line_no: 1,
    })),
    staff: [{ id: "staff-1", staff_code: "S1", name: "Test Seller", role: "sales", active: true }],
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const u = new URL(String(url));
    if (u.origin !== "https://erp.example.test" || !u.pathname.startsWith("/fonts/")) throw new Error(`unexpected fetch ${u.href}`);
    return new Response(readFileSync(`${PUBLIC}${u.pathname}`));
  });
});
afterEach(() => vi.restoreAllMocks());

describe("a 3PL person downloads a Delivery Order", () => {
  it("gets the ERP's own DO print, with no price, total or cost on it", async () => {
    const res = await ask(NORTH, "north-token");
    expect(res.status, await res.clone().text().then((t) => t.slice(0, 300))).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = pdfText(new Uint8Array(await res.arrayBuffer()));
    for (const shown of ["DELIVERY ORDER", "DO-TEST-1", "Test Customer One", "1 Example Road", "SOFA-TEST"]) expect(text).toContain(shown);
    for (const hidden of ["1234.56", "1,234.56", "2469.12", "2,469.12", "9876.54", "9,876.54", "543.21", "123456", "987654"]) expect(text).not.toContain(hidden);
    expect(text).not.toMatch(/\bRM\b|price|amount|balance|subtotal/i);
  });

  it("puts no sign-in-free scan QR on the 3PL's copy, and writes nothing to the DO", async () => {
    const from = vi.spyOn(sb, "from");
    const rows = sb.from("delivery_orders");
    await rows.update({ qr_token: null }).eq("id", NORTH);
    from.mockClear();
    expect((await ask(NORTH, "north-token")).status).toBe(200);
    const { data } = await sb.from("delivery_orders").select("qr_token").eq("id", NORTH).single();
    expect((data as { qr_token: string | null }).qr_token).toBeNull();
  });

  it("prints the letterhead of the 3PL person's own company", async () => {
    const text = pdfText(new Uint8Array(await (await ask(SISTER, "sister-token")).arrayBuffer()));
    expect(text).toContain("DO-TEST-3");
    expect(text).toMatch(/2990/);
  });

  it.each([
    ["another carrier's", SOUTH, "north-token"],
    ["another company's", SISTER, "north-token"],
    ["a sister company's, asked from the other side", NORTH, "sister-token"],
    ["an unknown", "do-nowhere", "north-token"],
  ])("refuses %s Delivery Order before the ERP reads anything", async (_name, key, token) => {
    const from = vi.spyOn(sb, "from");
    const res = await ask(key, token);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Delivery not found." });
    expect(from).not.toHaveBeenCalled();
  });

  it("asks for a sign-in when there is no session", async () => {
    expect((await ask(NORTH, null)).status).toBe(401);
    expect((await ask(NORTH, "made-up")).status).toBe(401);
  });

  it("prints nothing rather than another company's letterhead when the company cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const query = tdb.query.bind(tdb);
    tdb.query = (text, params) => (text.includes("FROM companies") ? Promise.resolve([]) : query(text, params));
    expect((await ask(SISTER, "sister-token")).status).toBe(500);
  });

  it("says so in words when the print cannot be made", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(globalThis.fetch).mockRejectedValue(new Error("fonts down"));
    vi.spyOn(sb, "from").mockImplementation(() => { throw new Error("database down"); });
    const res = await ask(NORTH, "north-token");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "The Delivery Order could not be made. Try again." });
  });
});
