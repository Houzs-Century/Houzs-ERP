/* The phone half of "check it first, then Create" (owner 2026-12-16): the form
   opens over the screen it was pressed on, filled from the crew's report, and
   the case exists only after Create Service Case. Desktop twin:
   pages/ServiceCases.fromReport.test.tsx. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../api/client", () => ({
  api: { get: h.get, post: h.post, patch: vi.fn(), del: vi.fn(), put: vi.fn(), fetchBlobUrl: vi.fn(async (p: string) => `blob:${p}`) },
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 9, name: "Zoe", position_name: "Operation Executive" }, can: () => true, canAny: () => true, pageAccess: {} }),
}));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => async () => {} }));
vi.mock("../vendor/scm/components/ChoiceDialog", () => ({ useChoice: () => async () => null }));

import "./MobileServiceCase";
import { MobileReportCaseForm } from "./MobileReportCaseForm";

const draft = {
  id: "i1", reported_on: "HC-DO-000100", doc_no: "HC-SO-000200", customer_name: "Acme Sdn Bhd", phone: "0123456789", ref_no: "R-1",
  complaint_issue: "Damaged: Leg cracked\nReported by the delivery crew (Ali) on 2026/12/15, HC-DO-000100 (SO HC-SO-000200).",
  issue_category: "Product defect(Supplier)", photo_count: 1, assr_case_id: null as number | null, assr_no: null as string | null,
};
let server: Record<string, (() => unknown) | undefined>;
const steps: string[] = [];
const onClose = vi.fn(() => { steps.push("closed"); });
const onOpenCase = vi.fn((id: number) => { steps.push(`case ${id}`); });

beforeEach(() => {
  steps.length = 0;
  server = {
    "/api/assr/delivery-issue/i1": () => ({ draft }),
    "/api/assr/lookup-items/HC-SO-000200": () => ({ items: [{ item_code: "TABLE-TOP", item_description: "Dining table top", qty: 1 }] }),
    "/api/assr/so-cases/HC-SO-000200": () => ({ cases: [{ id: 12, assr_no: "ASSR/2611-003", stage: "pending_review" }] }),
  };
  h.get.mockImplementation(async (url: string) => {
    const answer = server[url.split("?")[0]!];
    if (answer) return answer();
    return { data: [] };
  });
  h.post.mockResolvedValue({ id: 31, assr_no: "ASSR/2612-001" });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const openForm = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MobileReportCaseForm issueId="i1" onClose={onClose} onOpenCase={onOpenCase} />
  </QueryClientProvider>,
);
const createButton = () => screen.findByRole("button", { name: "Create Service Case" });

describe("the phone's New Service Case form filled from a delivery report", () => {
  it("shows what the crew reported on a fixed order, and Cancel leaves nothing behind", async () => {
    openForm();
    expect(await screen.findByText("From HC-DO-000100. No case is opened until you press Create Service Case.")).toBeTruthy();
    expect(screen.getByText("HC-SO-000200")).toBeTruthy();
    expect(screen.getByText("Acme Sdn Bhd")).toBeTruthy();
    expect(screen.getByText("Affected products (0)")).toBeTruthy();
    expect(screen.getByText("Choose the item with the problem.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change SO" })).toBeNull();
    expect(screen.getByDisplayValue(/^Damaged: Leg cracked/)).toBeTruthy();
    expect(screen.getByDisplayValue("Product defect(Supplier)")).toBeTruthy();
    expect(screen.getByDisplayValue("R-1")).toBeTruthy();
    expect(await screen.findByAltText("POD photo 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(steps).toEqual(["closed"]));
    expect(h.post).not.toHaveBeenCalled();
  });

  it("Create Service Case sends the report with the picked item, then opens the case", async () => {
    openForm();
    const item = await screen.findByRole("option", { name: /TABLE-TOP/ });
    fireEvent.change(item.closest("select")!, { target: { value: "TABLE-TOP" } });
    fireEvent.click(await createButton());
    await waitFor(() => expect(steps).toEqual(["closed", "case 31"]));
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.post).toHaveBeenCalledWith("/api/assr", expect.objectContaining({
      delivery_issue_id: "i1", doc_no: "HC-SO-000200", issue_category: "Product defect(Supplier)", ref_no: "R-1",
      items: [{ item_code: "TABLE-TOP", item_description: "Dining table top", qty: 1 }],
    }));
  });

  it("a refusal keeps the form open and says why, in the server's words", async () => {
    h.post.mockRejectedValue(new Error("TABLE-TOP is already on an open case of this order."));
    openForm();
    fireEvent.click(await createButton());
    expect((await screen.findByRole("alert")).textContent).toBe("TABLE-TOP is already on an open case of this order.");
    expect(steps).toEqual([]);
  });

  it("an earlier case of the order opens from the form", async () => {
    openForm();
    fireEvent.click(await screen.findByText("ASSR/2611-003"));
    expect(steps).toEqual(["closed", "case 12"]);
    expect(h.post).not.toHaveBeenCalled();
  });

  it("a report that already has its case offers that case, never a second one", async () => {
    server["/api/assr/delivery-issue/i1"] = () => ({ draft: { ...draft, assr_case_id: 29, assr_no: "ASSR/2611-009" } });
    openForm();
    expect(await screen.findByText("Service case ASSR/2611-009 was already opened for this report.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create Service Case" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open the case" }));
    expect(steps).toEqual(["closed", "case 29"]);
  });

  it("a report that could not be read says why and can be tried again", async () => {
    server["/api/assr/delivery-issue/i1"] = () => { throw new Error("The report was not found."); };
    openForm();
    expect((await screen.findByRole("alert")).textContent).toBe("The report was not found.");
    server["/api/assr/delivery-issue/i1"] = () => ({ draft });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await createButton()).toBeTruthy();
  });
});
