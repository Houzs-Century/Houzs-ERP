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
});
