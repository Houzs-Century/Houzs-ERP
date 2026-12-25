import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./MobileReportCaseForm", () => ({
  MobileReportCaseForm: ({ issueId, onClose }: { issueId: string; onClose: () => void }) => (
    <div data-testid="case-form">{issueId}<button type="button" onClick={onClose}>Cancel</button></div>
  ),
}));

import { MobileDeliveryIssues } from "./DeliveryIssueForm";
import type { DeliveryIssue } from "../vendor/scm/lib/delivery-issue-queries";

afterEach(cleanup);

const unlinked: DeliveryIssue = {
  id: "i9", delivery_order_id: "d1", do_number: "HC-DO-000100", so_doc_no: "HC-SO-000200",
  source_type: null, source_id: null, leg: null, kinds: ["damaged"], note: "Leg cracked",
  photo_keys: ["slips/a"], assr_case_id: null, assr_no: null, reported_by: 1, reported_at: "2026-11-16T02:00:00Z",
};

const onOpenCase = vi.fn();

function renderCard(canCreateCase: boolean, issue: DeliveryIssue = unlinked, openCase: ((id: number) => void) | null = onOpenCase) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}><MobileDeliveryIssues issues={[issue]} canCreateCase={canCreateCase} onOpenCase={openCase} /></QueryClientProvider>,
  );
}

describe("MobileDeliveryIssues — office create on the phone", () => {
  it("'Create service case' opens the form of that report; Cancel closes it", () => {
    renderCard(true);
    expect(screen.queryByTestId("case-form")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create service case" }));
    expect(screen.getByTestId("case-form").textContent).toContain("i9");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("case-form")).toBeNull();
  });

  it("shows no create button without the permission", () => {
    renderCard(false);
    expect(screen.queryByRole("button", { name: "Create service case" })).toBeNull();
  });

  it("once a case is opened it opens that case, and offers no second one", () => {
    renderCard(true, { ...unlinked, assr_case_id: 77, assr_no: "ASSR/2611-050" });
    expect(screen.queryByRole("button", { name: "Create service case" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Service case ASSR/2611-050" }));
    expect(onOpenCase).toHaveBeenCalledWith(77);
  });

  it("the crew's screens name the case in plain words", () => {
    renderCard(false, { ...unlinked, assr_case_id: 77, assr_no: "ASSR/2611-050" }, null);
    expect(screen.getByText(/Service case ASSR\/2611-050/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
