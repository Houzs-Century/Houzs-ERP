import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const opt = (value: string, label: string, group: string, over: Record<string, unknown>) => ({ value, label, group, kind: value, half: null, paid: true, claim: false, needsAttachment: false, ...over });
const DATA = {
  types: [
    opt("MEDICAL_LEAVE", "Medical Leave", "Medical", { needsAttachment: true }),
    opt("DENTAL_CLAIM", "Dental Claim Only", "Medical", { claim: true, needsAttachment: true }),
    opt("ANNUAL_LEAVE", "Annual Leave", "Annual", {}),
    opt("ANNUAL_LEAVE:PM", "Annual Leave - PM", "Annual", { kind: "ANNUAL_LEAVE", half: "PM" }),
  ],
  canApprove: false,
  mine: [
    { id: 5, leaveStatus: "DENTAL_CLAIM", half: null, option: "DENTAL_CLAIM", startDate: "2026-11-28", endDate: "2026-11-28", reason: "scaling", status: "APPROVED", rejectReason: null, reviewedByName: null, reviewedAt: null, attachments: [{ name: "receipt.jpg", type: "image/jpeg" }], claimAmountSen: 12000, payrollPeriod: "2026-12" },
  ],
  pending: [],
};

const { apiGet, apiPostForm } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPostForm: vi.fn(() => Promise.resolve({})) }));
vi.mock("../api/client", () => ({ api: { get: apiGet, postForm: apiPostForm, post: vi.fn(), del: vi.fn(), fetchBlobUrl: vi.fn() } }));

import { LeaveBody } from "./MobileLeave";
import { DialogProvider } from "../hooks/useDialog";

const show = () => {
  apiGet.mockResolvedValue(DATA);
  render(
    <DialogProvider><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LeaveBody />
    </QueryClientProvider></DialogProvider>,
  );
};

afterEach(() => {
  cleanup();
  apiPostForm.mockClear();
});

describe("Leave on the phone", () => {
  it("offers the same grouped picker and the three ways to attach", async () => {
    show();
    expect(await screen.findByRole("option", { name: "Annual Leave - PM" })).toBeTruthy();
    expect(screen.getByLabelText("Kind of leave").querySelectorAll("optgroup")).toHaveLength(2);
    for (const name of ["Upload file", "Photo", "Take photo"]) expect(screen.getByRole("button", { name })).toBeTruthy();
  });

  it("asks a claim for its amount and receipt, and does not send without them", async () => {
    show();
    await screen.findByRole("option", { name: "Dental Claim Only" });
    fireEvent.change(screen.getByLabelText("Kind of leave"), { target: { value: "DENTAL_CLAIM" } });
    expect(screen.getByText("Amount (RM)")).toBeTruthy();
    expect(screen.getByText("Attachments (required)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send leave request" }));
    expect(await screen.findByText("Enter the amount on the receipt.")).toBeTruthy();
    expect(apiPostForm).not.toHaveBeenCalled();
  });

  it("shows a paid claim with its amount, payroll month and attachment", async () => {
    show();
    expect(await screen.findByText(/Dental Claim Only · RM 120\.00/)).toBeTruthy();
    expect(screen.getByText(/paid with 2026-12 salary/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Photo 1" })).toBeTruthy();
  });
});
