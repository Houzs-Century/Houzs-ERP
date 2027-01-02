import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryProblem, DeliveryProblemConfig, DeliveryProblemList } from "../vendor/scm/lib/delivery-problem-queries";

const h = vi.hoisted(() => ({
  list: null as DeliveryProblemList | null,
  config: undefined as DeliveryProblemConfig | undefined,
  views: [] as string[],
  count: vi.fn(),
  rescheduled: vi.fn(),
  cancelDo: vi.fn(async () => true),
  confirm: vi.fn(async () => true),
  canAny: vi.fn(() => true),
  access: "edit",
}));

vi.mock("../vendor/scm/lib/delivery-problem-queries", async (orig) => ({
  ...(await orig<typeof import("../vendor/scm/lib/delivery-problem-queries")>()),
  useDeliveryProblems: (view: string) => { h.views.push(view); return { data: h.list, isError: false, isLoading: false }; },
  useDeliveryProblemConfig: () => ({ data: h.config }),
  useCountProblemDelivered: () => ({ mutate: h.count, isPending: false }),
  useMarkProblemRescheduled: () => ({ mutate: h.rescheduled, isPending: false }),
}));
vi.mock("../pages/scm-v2/use-do-cancel-action", () => ({ useDoCancelAction: () => ({ cancelDo: h.cancelDo, isPending: false }) }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => h.confirm }));
vi.mock("../vendor/scm/lib/dialog-service", () => ({ serviceNotify: vi.fn() }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ canAny: h.canAny, user: { position_name: "Logistic Admin", department_name: "Operation" }, can: () => false, pageAccess: () => h.access }),
}));

vi.mock("./MobileReportCaseForm", () => ({
  MobileReportCaseForm: ({ issueId, onClose }: { issueId: string; onClose: () => void }) => (
    <div data-testid="case-form">{issueId}<button type="button" onClick={onClose}>Cancel</button></div>
  ),
}));

import { MobileDriverProblems } from "./MobileDriverProblems";

const problem = (over: Partial<DeliveryProblem> = {}): DeliveryProblem => ({
  id: "p1", state: "decide", holdsInvoice: true, notDelivered: true, reattemptDate: null, doId: "do-1", doNumber: "HC-DO-001", doStatus: "DISPATCHED",
  soDocNo: "HC-SO-001", customer: "Wong", kinds: ["gate_shut"], labels: ["Gate shut"], note: "Nobody home",
  photoCount: 1, reportedAt: "2026-12-20T03:00:00Z", reportedBy: "Driver Ali", caseId: null, caseNo: null, caseStage: null,
  resolution: null, resolvedAt: null, resolvedBy: null, resolutionNote: null, invoiceNumbers: [],
  ...over,
});
const listOf = (problems: DeliveryProblem[], over: Partial<DeliveryProblemList> = {}): DeliveryProblemList => ({
  problems, noPhoto: [], unpressed: [], flow: { enabled: true, fromDate: "2026-12-15", activeToday: true }, canSettle: true, ...over,
});

const onBack = vi.fn();
const onOpenSo = vi.fn();
const onOpenCase = vi.fn();
const onOpenPod = vi.fn();
function Shell() {
  const [view, setView] = useState<"open" | "done">("open");
  return <MobileDriverProblems view={view} focusId={null} onView={setView} onBack={onBack} onOpenSo={onOpenSo} onOpenCase={onOpenCase} onOpenPod={onOpenPod} />;
}
const renderIt = () => {
  const client = new QueryClient();
  const screenOf = () => <QueryClientProvider client={client}><Shell /></QueryClientProvider>;
  const view = render(screenOf());
  return { listReadsAgain: () => { view.rerender(screenOf()); } };
};

beforeEach(() => { h.access = "edit"; h.list = listOf([problem()]); h.config = undefined; h.views = []; h.canAny.mockReturnValue(true); h.confirm.mockResolvedValue(true); h.cancelDo.mockResolvedValue(true); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("MobileDriverProblems", () => {
  it("shows the report as a card, and the order opens on the phone", () => {
    renderIt();
    expect(screen.getByText("Delivery Problems")).toBeTruthy();
    expect(screen.getByText("HC-DO-001")).toBeTruthy();
    expect(screen.getByText("Not delivered: decide")).toBeTruthy();
    expect(screen.getByText("Gate shut")).toBeTruthy();
    expect(screen.getByText(/by Driver Ali · 1 photo$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "HC-SO-001" }));
    expect(onOpenSo).toHaveBeenCalledWith("HC-SO-001");
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    expect(onBack).toHaveBeenCalled();
  });

  it("decides with the same three buttons as the desktop", async () => {
    renderIt();
    expect(screen.getByRole("button", { name: "Open service case" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Count as delivered" }));
    await waitFor(() => expect(h.count).toHaveBeenCalledWith({ id: "p1", note: null }, expect.anything()));
    fireEvent.click(screen.getByRole("button", { name: "Reschedule" }));
    await waitFor(() => expect(h.rescheduled).toHaveBeenCalled());
    expect(h.cancelDo).toHaveBeenCalledWith("do-1", "HC-DO-001");
  });

  it("Open service case opens the form of that report, which stays while the list re-reads itself", () => {
    const { listReadsAgain } = renderIt();
    expect(screen.queryByTestId("case-form")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open service case" }));
    expect(screen.getByTestId("case-form").textContent).toContain("p1");
    h.list = listOf([]);
    listReadsAgain();
    expect(screen.getByText("Nothing to decide.")).toBeTruthy();
    expect(screen.getByTestId("case-form").textContent).toContain("p1");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("case-form")).toBeNull();
    expect(h.count).not.toHaveBeenCalled();
  });

  it("a report with a case opens that case", () => {
    h.list = listOf([problem({ state: "waiting_case", caseId: 31, caseNo: "ASSR/2612-001", caseStage: "In progress" })]);
    renderIt();
    expect(screen.queryByRole("button", { name: "Open service case" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Service case ASSR/2612-001" }));
    expect(onOpenCase).toHaveBeenCalledWith(31);
  });

  it("groups the cards like the desktop: by what happened, then by problem", () => {
    const reason = (code: string, label: string, sortOrder: number) => ({ code, label, needsNote: false, active: true, sortOrder });
    h.config = { reasons: [reason("damaged", "Damaged", 10), reason("missing_part", "Missing part", 20)] } as DeliveryProblemConfig;
    h.list = listOf([
      problem({ id: "p2", doNumber: "HC-DO-002", holdsInvoice: false, notDelivered: false, kinds: ["missing_part"], labels: ["Missing part"] }),
      problem(),
      problem({ id: "p3", doNumber: "HC-DO-003", holdsInvoice: false, notDelivered: false, kinds: ["damaged"], labels: ["Damaged"] }),
    ]);
    renderIt();
    const groups = screen.getAllByTestId("m-problem-group");
    expect(groups.map((g) => g.firstElementChild?.textContent)).toEqual(["Not delivered (1)", "Reported after delivery (2)"]);
    expect(groups[1]?.textContent).toMatch(/Damaged \(1\).*HC-DO-003.*Missing part \(1\).*HC-DO-002/);
  });

  it("the Decided chip reads the decided list", () => {
    renderIt();
    fireEvent.click(screen.getByRole("button", { name: "Decided" }));
    expect(h.views.at(-1)).toBe("done");
  });

  it("without the permission nothing can be decided", () => {
    h.list = listOf([problem()], { canSettle: false });
    h.canAny.mockReturnValue(false);
    renderIt();
    expect(screen.queryByRole("button", { name: "Count as delivered" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open service case" })).toBeNull();
    expect(screen.getByText("Deciding needs the Delivery problems permission for your position.")).toBeTruthy();
  });

  it("says when the flow is off and when nothing waits", () => {
    h.list = listOf([], { flow: { enabled: false, fromDate: null, activeToday: false } });
    renderIt();
    expect(screen.getByText(/The delivery to invoice flow is off/)).toBeTruthy();
    expect(screen.getByText("Nothing to decide.")).toBeTruthy();
  });

  it("says how many deliveries lack a photo", () => {
    h.list = listOf([], { noPhoto: [{ doId: "d3", doNumber: "HC-DO-003", soDocNo: null, customer: null, deliveredDay: null }] });
    renderIt();
    expect(screen.getByText(/1 delivery is marked delivered without a photo/)).toBeTruthy();
    expect(screen.queryByText("Nothing to decide.")).toBeNull();
  });

  it("lists the deliveries whose day passed unpressed by transporter, and opens one's Proof of Delivery", () => {
    const unpressed = (id: string, transporter: string | null) => ({
      doId: id, doNumber: `HC-DO-${id}`, soDocNo: `HC-SO-${id}`, customer: "Lim", status: "LOADED", dueDay: "2026-12-29", amountSen: 120050,
      driver: "Driver Ali", lorryPlate: "AAA1", transporter, ownLorry: false,
    });
    h.list = listOf([], { unpressed: [unpressed("5", null), unpressed("6", "Carrier One")] });
    renderIt();
    expect(screen.queryByText("Nothing to decide.")).toBeNull();
    expect(screen.getByText("Day passed, not marked delivered")).toBeTruthy();
    expect(screen.getByText("2 deliveries · RM 2,401.00")).toBeTruthy();
    const cards = screen.getAllByTestId("m-unpressed-delivery");
    expect(cards.map((c) => c.textContent.match(/HC-DO-\d/)?.[0])).toEqual(["HC-DO-6", "HC-DO-5"]);
    expect(cards[0]!.textContent).toContain("Planned 29 Dec 2026Driver Ali · AAA1");
    fireEvent.click(screen.getByRole("button", { name: "HC-SO-5" }));
    expect(onOpenSo).toHaveBeenCalledWith("HC-SO-5");
    fireEvent.click(screen.getAllByRole("button", { name: "Delivered or Problem" })[0]!);
    expect(onOpenPod).toHaveBeenCalledWith("HC-DO-6");
    cleanup();
    h.access = "view";
    renderIt();
    expect(screen.getByText("HC-DO-6")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delivered or Problem" })).toBeNull();
  });
});
