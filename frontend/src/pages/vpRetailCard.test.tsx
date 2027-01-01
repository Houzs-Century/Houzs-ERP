import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiPost } = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock("../api/client", () => ({ api: { get: vi.fn(), post: apiPost, put: vi.fn() } }));

import { MobileVpRetailCard } from "../mobile/MobileVpRetailCard";
import type { VpStatus } from "../lib/venturePortalFeed";
import { VpRetailCard } from "./VpRetailCard";

afterEach(cleanup);
beforeEach(() => {
  apiPost.mockReset();
});

const status = (over: Partial<VpStatus> = {}): VpStatus => ({
  feed: { enabled: true, scope: "all", configKey: "k" },
  connection: { url: "https://portal.example/api/erp/v1/sales-orders", since: "", secret: { set: true, length: 48, tail: "9f2a", setAt: null }, ready: true },
  queue: { pending: 0, sent: 0, failed: 0, skipped: 0, maxAttempts: 6, batch: 25, lastSent: null, lastError: null, oldestPending: null },
  retail: {
    urlProblem: null,
    companies: [{ company_id: 2, delivered_at: "2026-12-31T16:10:38.206Z", portal_result: { products: 717, combos: 113, fabrics: 192 }, last_outcome: "sent", last_error: null }],
  },
  canManage: true,
  ...over,
});
const button = () => screen.queryByRole("button", { name: "Send price list again" });

describe.each([["desktop", VpRetailCard], ["phone", MobileVpRetailCard]] as const)("the 2990 price list card on the %s", (_surface, Card) => {
  it("shows when it was delivered and what the portal kept", () => {
    render(<Card status={status()} onChanged={vi.fn()} />);
    expect(screen.getByText("717 products, 113 sofa sets, 192 fabrics")).toBeTruthy();
    expect(screen.getByText(/^Delivered 2027\/01\/01/)).toBeTruthy();
  });

  it("sends the list again, says so, and reloads the page's figures", async () => {
    apiPost.mockResolvedValue({ companies: [{ companyId: 2, action: "sent", note: null }] });
    const onChanged = vi.fn();
    render(<Card status={status()} onChanged={onChanged} />);
    await userEvent.click(button()!);
    expect(apiPost).toHaveBeenCalledWith("/api/scm/venture-portal-feed/retail/send", {});
    expect((await screen.findByRole("status")).textContent).toMatch(/^Delivered\./);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("shows a refusal, and the button comes back", async () => {
    apiPost.mockRejectedValue(new Error("The ERP is busy"));
    render(<Card status={status()} onChanged={vi.fn()} />);
    await userEvent.click(button()!);
    expect((await screen.findByRole("status")).textContent).toBe("Not sent: The ERP is busy");
    expect((button() as HTMLButtonElement).disabled).toBe(false);
  });

  it("has no button for somebody who may only look, and a dead one while the feed is off", () => {
    const { rerender } = render(<Card status={status({ canManage: false })} onChanged={vi.fn()} />);
    expect(button()).toBeNull();
    rerender(<Card status={status({ feed: { enabled: false, scope: "off", configKey: "k" } })} onChanged={vi.fn()} />);
    expect((button() as HTMLButtonElement).disabled).toBe(true);
  });
});
