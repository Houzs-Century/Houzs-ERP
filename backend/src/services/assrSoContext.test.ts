import { describe, expect, it } from "vitest";
import type { Env } from "../types";
import { fetchScmSoContext } from "./assrSoContext";

const envWith = (row: Record<string, unknown> | null) =>
  ({
    DB: {
      prepare: (sql: string) => ({
        bind: () => ({
          first: async () =>
            row && Object.fromEntries(Object.entries(row).filter(([k]) => new RegExp(`\\b${k}\\b`).test(sql))),
        }),
      }),
    },
  }) as unknown as Env;

const soRow = (ref: string | null, customer_so_no: string | null) => ({
  debtor_name: "A", phone: null, sales_location: null, agent: null,
  ref, customer_so_no,
  address1: null, address2: null, address3: null, address4: null,
  postcode: null, city: null, customer_state: null, company_id: 1,
});

/* HC-0287: an SO imported from AutoCount keeps the original number in `ref`;
   the Ref No. box writes `customer_so_no`. A service case opened from that
   order must copy the edited number, like every SO screen (salesOrderRefOf). */
describe("fetchScmSoContext Ref", () => {
  it("copies the edited Ref No. (customer_so_no), not the AutoCount original", async () => {
    const out = await fetchScmSoContext(envWith(soRow("OLD-1", "NEW-1")), "HC-SO-1");
    expect(out?.context.Ref).toBe("NEW-1");
  });

  it("falls back to ref when the Ref No. was never edited", async () => {
    const out = await fetchScmSoContext(envWith(soRow("OLD-1", null)), "HC-SO-1");
    expect(out?.context.Ref).toBe("OLD-1");
  });

  it("is null when neither is set", async () => {
    const out = await fetchScmSoContext(envWith(soRow(null, "  ")), "HC-SO-1");
    expect(out?.context.Ref).toBeNull();
  });
});
