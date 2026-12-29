import { withEgressCaller } from "@houzs-it/egress-tracking";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { getSupabaseService } from "./supabase";

const ENV = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test-key" } as unknown as Env;

describe("egress-tracking wiring", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("the service client logs rest-bytes with table, caller and exact bytes, body unchanged", async () => {
    const body = JSON.stringify([{ doc_no: "SO-1", note: "é".repeat(20) }]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } })));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const { data } = await withEgressCaller("GET /api/scm/so/:id", async () =>
      getSupabaseService(ENV, null).from("mfg_sales_orders").select("doc_no,note"),
    );

    expect(data).toEqual(JSON.parse(body));
    const lines = log.mock.calls.map((c) => c[0] as { msg?: string }).filter((l) => l.msg === "rest-bytes");
    expect(lines).toEqual([
      { msg: "rest-bytes", table: "mfg_sales_orders", caller: "GET /api/scm/so/:id", method: "GET", bytes: new TextEncoder().encode(body).byteLength },
    ]);
  });

  const PACKED_ENV = { ...ENV, REST_PACKED: "on" } as Env;
  const PACKED_TYPE = { "content-type": "application/vnd.houzs.packed" };
  const ROWS = [{ doc_no: "SO-1" }, { doc_no: "SO-2" }];
  const sent = new Uint8Array([0, 0, 0, 0, ...new TextEncoder().encode(ROWS.map((r) => `,${JSON.stringify(r)}`).join(""))]);
  const accepts = (calls: unknown[][]) => calls.map((c) => new Headers((c[1] as RequestInit).headers).get("accept"));

  it("a packed list opens to its rows and is counted at the bytes that travelled", async () => {
    const fetched = vi.fn(async () => new Response(sent, { status: 206, headers: { ...PACKED_TYPE, "content-range": "0-1/7" } }));
    vi.stubGlobal("fetch", fetched);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const { data, count } = await getSupabaseService(PACKED_ENV, null).from("so").select("doc_no", { count: "exact" });

    expect({ data, count }).toEqual({ data: ROWS, count: 7 });
    expect(accepts(fetched.mock.calls)).toEqual(["application/vnd.houzs.packed, application/json;q=0.9"]);
    expect(log.mock.calls.map((c) => (c[0] as { bytes?: number }).bytes)).toEqual([sent.byteLength]);
  });

  it.each([0, 3])("an answer cut to %i bytes is read again without packing", async (length) => {
    const fetched = vi.fn()
      .mockResolvedValueOnce(new Response(sent.slice(0, length), { headers: PACKED_TYPE }))
      .mockResolvedValueOnce(Response.json(ROWS));
    vi.stubGlobal("fetch", fetched);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const { data } = await getSupabaseService(PACKED_ENV, null).from("so").select("doc_no");

    expect(data).toEqual(ROWS);
    expect(accepts(fetched.mock.calls)).toEqual(["application/vnd.houzs.packed, application/json;q=0.9", null]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it.each([
    ["the packer is missing", "42883", ROWS, 2],
    ["the read timed out", "57014", null, 1],
  ])("an error answer because %s (%s)", async (_why, code, rows, sends) => {
    const fetched = vi.fn()
      .mockResolvedValueOnce(Response.json({ code, message: "x" }, { status: 500 }))
      .mockResolvedValueOnce(Response.json(ROWS));
    vi.stubGlobal("fetch", fetched);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const { data } = await getSupabaseService(PACKED_ENV, null).from("so").select("doc_no");

    expect(data).toEqual(rows);
    expect(fetched).toHaveBeenCalledTimes(sends);
  });

  it("writes, single rows and head counts never ask for packing, and off means no read does", async () => {
    const fetched = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", fetched);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const on = getSupabaseService(PACKED_ENV, null);

    await on.from("so").insert({ doc_no: "SO-3" }).select();
    await on.from("so").select("doc_no").single();
    await on.from("so").select("*", { count: "exact", head: true });
    await on.rpc("fn_x", {}, { get: true });
    await getSupabaseService(ENV, null).from("so").select("doc_no");

    expect(fetched).toHaveBeenCalledTimes(5);
    expect(accepts(fetched.mock.calls).filter((a) => a?.includes("packed"))).toEqual([]);
  });
});
