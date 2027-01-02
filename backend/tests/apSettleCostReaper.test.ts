import { afterEach, describe, expect, it, vi } from "vitest";
import { settleApInvoicePaidSen } from "../src/scm/lib/ap-invoice-settlement";
import { reapOnce } from "../src/scm/lib/reaper";
import { sourceUnitCostByItemId } from "../src/scm/lib/source-cost";

afterEach(() => vi.restoreAllMocks());

describe("paying a supplier's AP invoice", () => {
  const missing = { code: "PGRST202", message: "" };
  const legacy = (invoice: Record<string, unknown> | null, saves: boolean[] = [true]) => {
    const updates: Record<string, unknown>[] = [];
    const sb = {
      rpc: async () => ({ data: null, error: missing }),
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: invoice, error: null }) }) }),
        update: (row: Record<string, unknown>) => {
          updates.push(row);
          const saved = saves[updates.length - 1] ?? false;
          return { eq: () => ({ eq: () => ({ select: async () => ({ data: saved ? [{ id: "A" }] : [], error: null }) }) }) };
        },
      }),
    };
    return { sb, updates };
  };

  it("asks the database for nothing when there is nothing to move", async () => {
    const rpc = vi.fn();
    for (const [id, delta] of [["", 100], ["A", 0], ["A", Number.NaN]] as const) {
      expect(await settleApInvoicePaidSen({ rpc }, id, delta)).toMatchObject({ ok: true, appliedSen: 0, reason: "no_delta" });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reports what the database applied and what it held back", async () => {
    const rpc = vi.fn(async () => ({ data: [{ applied_sen: 700 }], error: null }));
    expect(await settleApInvoicePaidSen({ rpc }, "A", 1000)).toEqual({ ok: true, appliedSen: 700, clampedSen: 300, reason: undefined });
    expect(rpc).toHaveBeenCalledWith("settle_api_paid_sen", { p_id: "A", p_delta: 1000 });
  });

  it("says so when the database refuses", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const rpc = async () => ({ data: null, error: { code: "42501", message: "refused" } });
    expect(await settleApInvoicePaidSen({ rpc }, "A", 1000)).toMatchObject({ ok: false, appliedSen: 0, reason: "refused" });
  });

  it("never pays past the invoice total, and marks it paid", async () => {
    const { sb, updates } = legacy({ paid_sen: 400, total_sen: 1000, status: "PARTIALLY_PAID" });
    expect(await settleApInvoicePaidSen(sb, "A", 900)).toMatchObject({ ok: true, appliedSen: 600, clampedSen: 300 });
    expect(updates).toEqual([{ paid_sen: 1000, status: "PAID" }]);
  });

  it("leaves a cancelled or unknown invoice alone", async () => {
    const cancelled = legacy({ paid_sen: 0, total_sen: 1000, status: "CANCELLED" });
    expect(await settleApInvoicePaidSen(cancelled.sb, "A", 500)).toMatchObject({ appliedSen: 0, reason: "not_live" });
    expect(await settleApInvoicePaidSen(legacy(null).sb, "A", 500)).toMatchObject({ appliedSen: 0, reason: "not_found" });
    expect(cancelled.updates).toEqual([]);
  });

  it("tries again when someone else moved the invoice, then gives up out loud", async () => {
    const second = legacy({ paid_sen: 0, total_sen: 1000, status: "POSTED" }, [false, true]);
    expect(await settleApInvoicePaidSen(second.sb, "A", 500)).toMatchObject({ ok: true, appliedSen: 500 });
    const never = legacy({ paid_sen: 0, total_sen: 1000, status: "POSTED" }, []);
    expect(await settleApInvoicePaidSen(never.sb, "A", 500)).toMatchObject({ ok: false, appliedSen: 0, reason: "contention" });
    expect(never.updates).toHaveLength(6);
  });
});

describe("the cost a line takes from its source line", () => {
  const sbWith = (rows: { id: string; unit_cost_sen: number | null }[]) => {
    const scoped: unknown[][] = [];
    const q = { select: () => q, in: () => q, order: () => q, eq: (...a: unknown[]) => (scoped.push(a), q), range: async () => ({ data: rows, error: null }) };
    return { sb: { from: () => q }, scoped };
  };

  it("reads each line once, inside the company, and leaves out a line that is gone", async () => {
    const { sb, scoped } = sbWith([{ id: "a", unit_cost_sen: 1250 }, { id: "b", unit_cost_sen: null }]);
    const got = await sourceUnitCostByItemId(sb, "delivery_order_items", ["a", "a", null, "b", "gone"], 2);
    expect([...got]).toEqual([["a", 1250], ["b", 0]]);
    expect(got.has("gone")).toBe(false);
    expect(scoped).toEqual([["company_id", 2]]);
  });

  it("asks nothing for no lines", async () => {
    expect((await sourceUnitCostByItemId({}, "delivery_order_items", [null, undefined], 1)).size).toBe(0);
  });
});

describe("clearing payment slips nobody finished uploading", () => {
  const sbWith = (rows: { id: string; r2_key: string }[], updateError: unknown = null) => ({
    rpc: async (name: string) => (name === "lease_orphan_slips" ? { data: rows, error: null } : { data: 4, error: null }),
    from: () => ({ update: () => ({ eq: async () => ({ error: updateError }) }) }),
  });
  const rows = [{ id: "1", r2_key: "k1" }, { id: "2", r2_key: "k2" }];

  it("counts a slip as cleared only when the picture and the record are both done", async () => {
    const remove = vi.fn(async (key: string) => { if (key === "k2") throw new Error("storage"); });
    expect(await reapOnce(sbWith(rows), { SLIPS: { delete: remove } } as never, "w")).toEqual({ claimed: 2, deleted: 1, errors: 1, remaining: 4 });
    expect(await reapOnce(sbWith(rows, { message: "x" }), { SLIPS: { delete: async () => {} } } as never, "w")).toMatchObject({ deleted: 0, errors: 2 });
  });

  it("deletes nothing when it could not claim any", async () => {
    const remove = vi.fn();
    const sb = { rpc: async () => ({ data: null, error: { message: "down" } }) };
    expect(await reapOnce(sb, { SLIPS: { delete: remove } } as never, "w")).toEqual({ claimed: 0, deleted: 0, errors: 1, remaining: 0 });
    expect(remove).not.toHaveBeenCalled();
  });
});
