import { describe, expect, it } from "vitest";
import { isDocumentDetailKey, queryClient } from "./queryClient";

describe("document detail re-reads when the app comes back", () => {
  it("covers every document detail and nothing else", () => {
    expect(isDocumentDetailKey(["mfg-sales-order-detail", "HC-SO-2611-302"])).toBe(true);
    expect(isDocumentDetailKey(["mfg-purchase-order-detail", "x"])).toBe(true);
    expect(isDocumentDetailKey(["grn-detail", "x"])).toBe(true);
    expect(isDocumentDetailKey(["mfg-sales-orders-paged", 0, 100])).toBe(false);
    expect(isDocumentDetailKey(["mfg-sales-order-detail-lines"])).toBe(false);
    expect(isDocumentDetailKey([])).toBe(false);
  });

  it("is the client default, so a detail opened before an approval elsewhere is refreshed on resume", () => {
    const opt = queryClient.getDefaultOptions().queries?.refetchOnWindowFocus;
    expect(typeof opt).toBe("function");
    queryClient.setQueryData(["mfg-sales-order-detail", "HC-SO-2611-302"], { salesOrder: {} });
    queryClient.setQueryData(["mfg-sales-orders-paged", 0, 100], { salesOrders: [] });
    const detail = queryClient.getQueryCache().find({ queryKey: ["mfg-sales-order-detail", "HC-SO-2611-302"] })!;
    const list = queryClient.getQueryCache().find({ queryKey: ["mfg-sales-orders-paged", 0, 100] })!;
    const fn = opt as (q: typeof detail) => boolean;
    expect(fn(detail)).toBe(true);
    expect(fn(list)).toBe(false);
    queryClient.clear();
  });
});
