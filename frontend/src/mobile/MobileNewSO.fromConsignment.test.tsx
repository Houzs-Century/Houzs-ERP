import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../vendor/scm/lib/authed-fetch", async (orig) => ({
  ...(await orig<typeof import("../vendor/scm/lib/authed-fetch")>()),
  authedFetch: vi.fn((path: string) => {
    if (path === "/consignment-notes/cn-1") {
      return Promise.resolve({
        deliveryOrder: { do_number: "HC-CN-2612-003", debtor_name: "Tan Mei Ling", phone: "+60123450000", address1: "8 Jalan Kenari", state: "Selangor", status: "DISPATCHED" },
        items: [
          { id: "n1", item_code: "REGAL-(K)", item_group: "bedframe", description: "REGAL BEDFRAME 6FT", qty: 1, unit_price_sen: 0, variants: {} },
          { id: "n2", item_code: "MATT-K", item_group: "mattress", description: "MATT K", qty: 1, unit_price_sen: 0, variants: {} },
        ],
      });
    }
    if (path === "/consignment-notes/cn-1/so-links") return Promise.resolve({ lines: [{ lineId: "n1", soDocNo: null }, { lineId: "n2", soDocNo: "HC-SO-2612-001" }] });
    return new Promise(() => undefined);
  }),
}));
vi.mock("../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => vi.fn() }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => vi.fn(), usePrompt: () => vi.fn() }));
vi.mock("../vendor/scm/components/PromptDialog", () => ({ usePrompt: () => vi.fn() }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: { id: 1, name: "Owner" }, can: () => true }) }));
vi.mock("../vendor/scm/lib/auth", async (orig) => ({
  ...(await orig<typeof import("../vendor/scm/lib/auth")>()),
  useAuth: () => ({ staff: null, user: null }),
}));

import { MobileNewSO } from "./MobileNewSO";

afterEach(() => cleanup());

describe("phone Transfer to Sales Order from a Consignment Note", () => {
  it("seeds the customer and only the lines not yet serving a Sales Order", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MobileNewSO mode="new" openAddLine={false} onBack={() => undefined} loaner={{ kind: "cn", key: "cn-1" }} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByDisplayValue("Tan Mei Ling")).toBeTruthy());
    expect(screen.getByDisplayValue("8 Jalan Kenari")).toBeTruthy();
    expect(container.textContent).toContain("REGAL BEDFRAME 6FT");
    expect(container.textContent).not.toContain("MATT K");
  });
});
