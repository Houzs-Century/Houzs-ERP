/* A service case from a delivery crew's report (owner 2026-12-16: 先检查，按了
   Create Case 才开): the button opens the New Service Case form filled from the
   report, nothing exists until Create Case, and the case page's Back returns to
   the page the report was on. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toastError: vi.fn() }));
vi.mock("../api/client", async (orig) => ({
  ...(await orig<typeof import("../api/client")>()),
  api: { get: h.get, post: h.post, fetchBlobUrl: vi.fn(async (p: string) => `blob:${p}`) },
}));
vi.mock("../auth/AuthContext", async (orig) => ({
  ...(await orig<typeof import("../auth/AuthContext")>()),
  useAuth: () => ({ user: { id: 1, permissions: ["*"] }, can: () => true, canAny: () => true, pageAccess: () => "full" }),
}));
vi.mock("../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: h.toastError }) }));
vi.mock("../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn(async () => true) }) }));

import { NewCaseFromReport, ServiceCaseDetail } from "./ServiceCases";
import { ReportCaseForm } from "../components/assr/ReportCaseForm";
import { WorkspaceTabs } from "../components/WorkspaceTabs";
import { resetWorkspaceTabsForTests } from "../lib/workspaceTabs";

const draft = {
  id: "i1", reported_on: "HC-DO-000100", doc_no: "HC-SO-000200", customer_name: "Acme Sdn Bhd", phone: "0123456789", ref_no: "R-1",
  complaint_issue: "Damaged: Leg cracked\nReported by the delivery crew (Ali) on 2026/12/15, HC-DO-000100 (SO HC-SO-000200).",
  issue_category: "Product defect(Supplier)", photo_count: 2, assr_case_id: null as number | null, assr_no: null as string | null,
};
const items = [
  { item_code: "TABLE-TOP", item_description: "Dining table top", qty: 1 },
  { item_code: "CHAIR", item_description: "Dining chair", qty: 6 },
];
let server: Record<string, (() => unknown) | undefined>;

beforeEach(() => {
  sessionStorage.clear();
  resetWorkspaceTabsForTests();
  server = {
    "/api/assr/delivery-issue/i1": () => ({ draft }),
    "/api/assr/lookup-items/HC-SO-000200": () => ({ items }),
    "/api/assr/so-cases/HC-SO-000200": () => ({ cases: [] }),
    "/api/assr/lookups/issue-categories": () => ({ data: [{ slug: "others", name: "Others" }] }),
    "/api/assr/lookups/product-categories": () => ({ data: [] }),
    "/api/assr/31": () => ({
      case: { id: 31, assr_no: "ASSR/2612-001", doc_no: "HC-SO-000200", customer_name: "Acme Sdn Bhd", stage: "pending_review", status: "open", priority: "normal", opened_from: "HC-DO-000100", created_at: "2026-12-16T02:00:00Z" },
      items: [], attachments: [], activity: [], logistics: null, related_pos: [], stage_history: [],
    }),
  };
  h.get.mockImplementation(async (url: string) => {
    const answer = server[url.split("?")[0]!];
    if (answer) return answer();
    return { data: [] };
  });
  h.post.mockResolvedValue({ id: 31, assr_no: "ASSR/2612-001" });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const onClose = vi.fn();
const onCreated = vi.fn();
const withClient = (ui: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>
);
const openForm = () => render(withClient(
  <MemoryRouter><NewCaseFromReport issueId="i1" onClose={onClose} onCreated={onCreated} /></MemoryRouter>,
));
const itemBox = async (code: string) =>
  (await screen.findByText(code)).closest("label")!.querySelector<HTMLInputElement>("input[type=checkbox]")!;

describe("the New Service Case form filled from a delivery report", () => {
  it("shows what the crew reported, and Cancel leaves nothing behind", async () => {
    openForm();
    expect(await screen.findByText("From HC-DO-000100. No case is opened until you press Create Case.")).toBeTruthy();
    expect(screen.getByText("HC-SO-000200")).toBeTruthy();
    expect(screen.getByText("Acme Sdn Bhd")).toBeTruthy();
    expect(screen.getByDisplayValue(/^Damaged: Leg cracked/)).toBeTruthy();
    expect(screen.getByDisplayValue("Product defect(Supplier)")).toBeTruthy();
    expect(screen.getByDisplayValue("R-1")).toBeTruthy();
    expect(screen.getByText("Photos from the driver")).toBeTruthy();
    expect(await screen.findByAltText("POD photo 2")).toBeTruthy();
    expect((await itemBox("TABLE-TOP")).checked).toBe(false);
    expect(screen.getByText("Tick the item with the problem.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(h.post).not.toHaveBeenCalled();
  });

  it("Create Case sends the report with the ticked item and what was corrected", async () => {
    openForm();
    fireEvent.click(await itemBox("CHAIR"));
    fireEvent.change(screen.getByDisplayValue(/^Damaged: Leg cracked/), { target: { value: "Two chairs cracked" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Case" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(31));
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.post).toHaveBeenCalledWith("/api/assr", expect.objectContaining({
      delivery_issue_id: "i1", doc_no: "HC-SO-000200", complaint_issue: "Two chairs cracked",
      issue_category: "Product defect(Supplier)", ref_no: "R-1",
      items: [{ item_code: "CHAIR", item_description: "Dining chair", qty: 6 }],
    }));
  });

  it("a refusal keeps the form open and says why", async () => {
    h.post.mockRejectedValue(new Error("CHAIR is already on an open case of this order."));
    openForm();
    fireEvent.click(await itemBox("CHAIR"));
    fireEvent.click(screen.getByRole("button", { name: "Create Case" }));
    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith(expect.stringContaining("CHAIR is already on an open case of this order.")));
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Create Case" })).toBeTruthy();
  });

  it("a report that already has its case offers that case, never a second one", async () => {
    server["/api/assr/delivery-issue/i1"] = () => ({ draft: { ...draft, assr_case_id: 29, assr_no: "ASSR/2611-009" } });
    openForm();
    expect(await screen.findByText("Service case ASSR/2611-009 was already opened for this report.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create Case" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open the case" }));
    expect(onCreated).toHaveBeenCalledWith(29);
  });

  it("a report that could not be read says why and can be tried again", async () => {
    server["/api/assr/delivery-issue/i1"] = () => { throw new Error("The report was not found."); };
    openForm();
    expect((await screen.findByRole("alert")).textContent).toBe("The report was not found.");
    server["/api/assr/delivery-issue/i1"] = () => ({ draft });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Create Case" })).toBeTruthy();
  });

  it("items that did not load can be asked for again: the order cannot be typed here", async () => {
    server["/api/assr/lookup-items/HC-SO-000200"] = () => { throw new Error("Network"); };
    openForm();
    const again = await screen.findByRole("button", { name: "Load the items again" });
    server["/api/assr/lookup-items/HC-SO-000200"] = () => ({ items });
    fireEvent.click(again);
    expect(await itemBox("CHAIR")).toBeTruthy();
  });

  it("Escape in the photo viewer closes the photo, not the form", async () => {
    openForm();
    fireEvent.click(await screen.findByLabelText("Open photo 1 of 2"));
    expect(screen.getByRole("dialog", { name: "POD photo viewer" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "POD photo viewer" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe("Back from the case", () => {
  function Where() {
    const { pathname, search } = useLocation();
    return <div data-testid="where">{pathname + search}</div>;
  }

  it("names Delivery Problems and returns to the list as it was", async () => {
    render(withClient(
      <MemoryRouter initialEntries={["/scm/driver-problems?view=done"]}>
        <WorkspaceTabs />
        <Where />
        <Routes>
          <Route path="/scm/driver-problems" element={<ReportCaseForm issueId="i1" onClose={onClose} />} />
          <Route path="/assr/:id" element={<ServiceCaseDetail />} />
        </Routes>
      </MemoryRouter>,
    ));
    fireEvent.click(await screen.findByRole("button", { name: "Create Case" }));
    const back = await screen.findByRole("button", { name: "Back to Delivery Problems" });
    expect(screen.getByTestId("where").textContent).toBe("/assr/31");
    expect(await screen.findByText(/Opened from HC-DO-000100/)).toBeTruthy();
    fireEvent.click(back);
    expect(screen.getByTestId("where").textContent).toBe("/scm/driver-problems?view=done");
  });

  it("stays the plain Back of Service Cases when the case was opened from its own list", async () => {
    render(withClient(
      <MemoryRouter initialEntries={["/assr/31"]}>
        <WorkspaceTabs />
        <Where />
        <Routes>
          <Route path="/assr" element={<div>Cases list</div>} />
          <Route path="/assr/:id" element={<ServiceCaseDetail />} />
        </Routes>
      </MemoryRouter>,
    ));
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(screen.getByTestId("where").textContent).toBe("/assr");
  });
});
