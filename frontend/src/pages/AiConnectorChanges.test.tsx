import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { AiConnectorChanges, kindText, type FeedItem } from "./AiConnectorChanges";

const wrap = (n: ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{n}</QueryClientProvider>;
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const item: FeedItem = { id: "el:1", at: "2026-12-17T03:04:00Z", who: "ZZTEST Buyer", author: "person", module: "purchasing", kind: "PURCHASE_ORDER", doc: "PO-ZZTEST-1", action: "UPDATE", summary: "", fields: [{ field: "remark", from: "a", to: "b" }] };

describe("What changed", () => {
  it("lists the server's rows with before -> after, and asks again for a module and a window", async () => {
    api.get.mockResolvedValue({ window: { since: "", hours: 24 }, modules: ["purchasing", "delivery"], items: [item] });
    render(wrap(<AiConnectorChanges />));
    expect(await screen.findByText("ZZTEST Buyer")).toBeTruthy();
    expect(screen.getByText("Purchase order PO-ZZTEST-1 · UPDATE")).toBeTruthy();
    expect(screen.getByText("2026/12/17 11:04")).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/api/audit-feed?hours=24&limit=100", expect.anything());
    fireEvent.change(screen.getByLabelText("Module"), { target: { value: "delivery" } });
    fireEvent.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/audit-feed?hours=168&limit=100&module=delivery", expect.anything()));
  });

  it("nothing for someone who can read no module", async () => {
    api.get.mockResolvedValue({ window: { since: "", hours: 24 }, modules: [], items: [] });
    const { container } = render(wrap(<AiConnectorChanges />));
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("kind as a person reads it", () => {
    expect(kindText("hr_employee")).toBe("Hr employee");
    expect(kindText("SALES_ORDER")).toBe("Sales order");
  });
});
