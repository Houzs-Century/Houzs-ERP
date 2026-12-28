import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ detail: {} as Record<string, unknown> }));

vi.mock("../vendor/scm/lib/authed-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../vendor/scm/lib/authed-fetch")>()),
  authedFetch: vi.fn(async (path: string) => (/^\/delivery-orders-mfg\/[^/?]+$/.test(path) ? h.detail : {})),
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u-1", role: "admin", permissions: ["*"] }, can: () => true, canAny: () => true, pageAccess: () => "edit" }),
}));
vi.mock("../hooks/useStaffLookup", () => ({ useStaffLookup: () => ({ nameOf: () => "" }) }));
vi.mock("../vendor/scm/components/FlowDocFilesCard", () => ({ FlowDocFilesCard: () => null }));
vi.mock("../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => vi.fn() }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("../vendor/scm/components/PromptDialog", () => ({ usePrompt: () => vi.fn() }));
vi.mock("./MobileRelationshipMap", () => ({ MobileRelationshipMap: () => null }));

import { MobileModuleDetail } from "./MobileModuleDetail";

const open = async (status: string, extra: Record<string, unknown>) => {
  h.detail = { deliveryOrder: { id: "do-1", do_number: "HC-DO-1", status, delivery_type: "POSTAGE", courier_lock: null, ...extra }, items: [] };
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><MobileModuleDetail moduleKey="delivery-orders-mfg" row={{ id: "do-1" }} title="Document" onBack={() => {}} onPOD={() => {}} /></MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findAllByText("HC-DO-1");
};
const button = (name: string) => screen.queryByRole("button", { name });

afterEach(cleanup);

describe("a postage DO on the phone: only the courier moves it", () => {
  it.each([["LOADED", "Confirm Loaded"], ["DISPATCHED", "Mark In Transit"], ["IN_TRANSIT", "Cancel"]])("%s has no status button, no POD and says why", async (status, step) => {
    await open(status, {});
    expect(await screen.findByText(/Its status follows the courier/)).toBeTruthy();
    for (const b of [step, "Cancel", "Proof of Delivery"]) expect(button(b)).toBeNull();
  });

  it("a delivered one keeps the POD screen, where a problem after delivery is reported", async () => {
    await open("DELIVERED", {});
    expect(await screen.findByRole("button", { name: "Proof of Delivery" })).toBeTruthy();
    expect(button("Cancel")).toBeNull();
  });

  it("a draft never sent to the courier can only be cancelled", async () => {
    await open("DRAFT", {});
    expect(await screen.findByText(/confirmed by itself/)).toBeTruthy();
    expect(button("Cancel")).toBeTruthy();
    expect(button("Confirm")).toBeNull();
  });

  it("a draft the courier has shows the reason of the server", async () => {
    await open("DRAFT", { courier_lock: "HC-DO-1 is being booked with the courier." });
    expect(await screen.findByText("HC-DO-1 is being booked with the courier.")).toBeTruthy();
    expect(button("Cancel")).toBeNull();
  });

  it("a lorry DO keeps its buttons", async () => {
    await open("LOADED", { delivery_type: null });
    for (const b of ["Confirm Loaded", "Cancel", "Proof of Delivery"]) expect(await screen.findByRole("button", { name: b })).toBeTruthy();
  });
});
