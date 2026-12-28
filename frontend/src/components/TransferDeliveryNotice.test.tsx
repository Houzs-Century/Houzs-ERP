import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";

const state = vi.hoisted(() => ({
  user: { id: 1, permissions: [] as string[], position_capabilities: ["scm.transfer.arrange_delivery"] },
  rows: [] as Array<Record<string, unknown>>,
  enabled: null as boolean | null,
  clear: vi.fn(),
}));

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock("../vendor/scm/lib/stock-queries", () => ({
  useTransfersAwaitingDelivery: (enabled: boolean) => {
    state.enabled = enabled;
    return { data: enabled ? state.rows : undefined };
  },
  useMarkTransferDeliveryNotNeeded: () => ({ mutate: state.clear, isPending: false }),
}));

import { TransferDeliveryNotice, noticeSignature } from "./TransferDeliveryNotice";

const row = (id: string, no: string) => ({
  id, transferNo: no, transferDate: "2026-12-14", createdAt: "2026-12-14T00:00:00Z",
  notes: null, fromCode: "SR-2990", toCode: "BLK",
});

function Where() {
  const loc = useLocation();
  const navigate = useNavigate();
  return (
    <div>
      <div data-testid="where">{loc.pathname + loc.search}</div>
      <button type="button" onClick={() => navigate("/scm/delivery-planning")}>leave</button>
    </div>
  );
}

const mount = (shell: "desktop" | "mobile") => render(
  <MemoryRouter initialEntries={["/home"]}>
    <TransferDeliveryNotice shell={shell} />
    <Routes><Route path="*" element={<Where />} /></Routes>
  </MemoryRouter>,
);

describe("TransferDeliveryNotice", () => {
  beforeEach(() => {
    state.user = { id: 1, permissions: [], position_capabilities: ["scm.transfer.arrange_delivery"] };
    state.rows = [row("st-1", "2990-ST-0000-001"), row("st-2", "2990-ST-0000-002")];
    state.clear.mockReset();
  });

  it("lists every waiting transfer with its route", () => {
    mount("desktop");
    expect(screen.getByText("2 stock transfers need a lorry")).toBeTruthy();
    expect(screen.getAllByTestId("transfer-delivery-row")).toHaveLength(2);
    expect(screen.getAllByText(/SR-2990 to BLK/)).toHaveLength(2);
  });

  it("stays shut and asks the server nothing for a user without the capability", () => {
    state.user = { id: 1, permissions: ["scm.access"], position_capabilities: ["scm.transfer.acknowledge"] };
    mount("desktop");
    expect(state.enabled).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stays shut when nothing is waiting", () => {
    state.rows = [];
    mount("desktop");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Arrange opens Delivery Planning with that transfer and closes the notice", () => {
    mount("desktop");
    fireEvent.click(screen.getAllByText("Arrange")[1]!);
    expect(screen.getByTestId("where").textContent).toBe("/scm/delivery-planning?newTransfer=st-2");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("comes back for what is still waiting once the job form is left", () => {
    mount("desktop");
    fireEvent.click(screen.getAllByText("Arrange")[0]!);
    expect(screen.queryByRole("dialog")).toBeNull();
    state.rows = [row("st-2", "2990-ST-0000-002")];
    fireEvent.click(screen.getByText("leave"));
    expect(screen.getByText("1 stock transfer needs a lorry")).toBeTruthy();
  });

  it("Later hides it until the waiting list changes", () => {
    const view = mount("desktop");
    fireEvent.click(screen.getByText("Later"));
    expect(screen.queryByRole("dialog")).toBeNull();
    state.rows = [...state.rows, row("st-3", "2990-ST-0000-003")];
    view.rerender(
      <MemoryRouter initialEntries={["/home"]}>
        <TransferDeliveryNotice shell="desktop" />
        <Routes><Route path="*" element={<Where />} /></Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText("3 stock transfers need a lorry")).toBeTruthy();
  });

  it("No lorry needed sends that transfer to the server", () => {
    mount("desktop");
    fireEvent.click(screen.getAllByText("No lorry needed")[0]!);
    expect(state.clear).toHaveBeenCalledWith("st-1");
  });

  it("the phone lists the transfers and points to the computer instead of Arrange", () => {
    mount("mobile");
    expect(screen.queryByText("Arrange")).toBeNull();
    expect(screen.getByText(/Arrange the lorry in Delivery Planning/)).toBeTruthy();
  });

  it("the signature is the ordered id list", () => {
    expect(noticeSignature([{ id: "a" }, { id: "b" }])).toBe("a,b");
  });
});
