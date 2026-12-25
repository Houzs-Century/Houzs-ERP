import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

const opt = (value: string, label: string, group: string, over: Record<string, unknown>) => ({ value, label, group, kind: value, half: null, paid: true, claim: false, needsAttachment: false, ...over });
const row = (id: number, leaveStatus: string, startDate: string, endDate: string, reason: string, status: string, over: Record<string, unknown>) => ({
  id, leaveStatus, half: null, option: leaveStatus, startDate, endDate, reason, status, rejectReason: null, reviewedByName: null, reviewedAt: null, attachments: [], claimAmountSen: null, payrollPeriod: null, ...over,
});
const DATA = {
  types: [
    opt("MEDICAL_LEAVE", "Medical Leave", "Medical", { needsAttachment: true }),
    opt("MEDICAL_CLAIM", "Medical Claim Only", "Medical", { claim: true, needsAttachment: true }),
    opt("ANNUAL_LEAVE", "Annual Leave", "Annual", {}),
    opt("ANNUAL_LEAVE:AM", "Annual Leave - AM", "Annual", { kind: "ANNUAL_LEAVE", half: "AM" }),
    opt("UNPAID_LEAVE", "Unpaid Leave", "Unpaid", { paid: false }),
  ],
  settings: { source: "builtin", failure: "not-configured", fetchedAt: null, notices: ["HRIS leave type \"Study Leave\" (code study) is not offered in ERP yet: ERP cannot store it."] },
  canApprove: true,
  mine: [
    row(1, "ANNUAL_LEAVE", "2026-11-20", "2026-11-21", "family trip", "APPROVED", { reviewedByName: "Sana Khan", reviewedAt: "2026-11-19T10:00:00Z" }),
    row(2, "MEDICAL_LEAVE", "2026-11-25", "2026-11-25", "fever", "PENDING", { attachments: [{ name: "mc.jpg", type: "image/jpeg" }] }),
    row(3, "UNPAID_LEAVE", "2026-10-01", "2026-10-02", "errand", "REJECTED", { rejectReason: "short-staffed that week", reviewedByName: "Sana Khan", reviewedAt: "2026-09-30T09:00:00Z" }),
    row(4, "ANNUAL_LEAVE", "2026-11-27", "2026-11-27", "school run", "APPROVED", { half: "AM", option: "ANNUAL_LEAVE:AM", reviewedByName: "Sana Khan" }),
    row(5, "MEDICAL_CLAIM", "2026-11-28", "2026-11-28", "clinic visit", "APPROVED", { claimAmountSen: 8550, payrollPeriod: "2026-12", reviewedByName: "Sana Khan", attachments: [{ name: "receipt.pdf", type: "application/pdf" }] }),
  ],
  pending: [{ ...row(9, "ANNUAL_LEAVE", "2026-12-01", "2026-12-02", "holiday", "PENDING", {}), employeeName: "Bilal Yousaf", empNo: "HCFW0002" }],
  teamHistory: [{ ...row(20, "ANNUAL_LEAVE", "2026-11-10", "2026-11-11", "wedding", "APPROVED", { reviewedByName: "Sana Khan", reviewedAt: "2026-11-09T08:00:00Z" }), employeeName: "Ravi Kumar", empNo: "HCFW0005" }],
};

vi.mock("../../hooks/useQuery", () => ({ useQuery: () => ({ data: DATA, loading: false, fetching: false, placeholder: false, error: null, reload: vi.fn() }) }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: () => Promise.resolve(true) }) }));
const { apiGet, apiPost, apiDel, apiPostForm, apiBlobUrl } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(() => Promise.resolve({})),
  apiDel: vi.fn(() => Promise.resolve({})),
  apiPostForm: vi.fn((_path: string, _form: FormData) => Promise.resolve({})),
  apiBlobUrl: vi.fn(() => Promise.resolve("blob:x")),
}));
vi.mock("../../api/client", () => ({ api: { get: apiGet, post: apiPost, del: apiDel, postForm: apiPostForm, fetchBlobUrl: apiBlobUrl } }));

import { LeavePage } from "./LeavePage";

afterEach(() => {
  cleanup();
  apiPost.mockClear();
  apiDel.mockClear();
  apiPostForm.mockClear();
});

describe("HR Leave desktop page", () => {
  it("tells HR which leave list is in use and what HRIS has that ERP cannot take", () => {
    render(<LeavePage />, { wrapper: MemoryRouter });
    expect(screen.getByText(/built-in leave types/)).toBeTruthy();
    expect(screen.getByText(/Study Leave/)).toBeTruthy();
  });

  it("lists my requests with their status and a reject reason", () => {
    render(<LeavePage />, { wrapper: MemoryRouter });
    expect(screen.getByText("family trip")).toBeTruthy();
    expect(screen.getByText("fever")).toBeTruthy();
    expect(screen.getByText("Rejected: short-staffed that week")).toBeTruthy();
    expect(screen.getAllByText("Approved").length).toBeGreaterThanOrEqual(1);
  });

  it("shows the approver pending queue and approves to the review endpoint", async () => {
    render(<LeavePage />, { wrapper: MemoryRouter });
    expect(screen.getByText("Bilal Yousaf")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/attendance/leave/9/review", { decision: "approve", reason: "" }));
  });

  it("rejects a pending request with a reason", async () => {
    render(<LeavePage />, { wrapper: MemoryRouter });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    fireEvent.change(screen.getByPlaceholderText("e.g. short-staffed that week"), { target: { value: "no cover" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Reject" }).at(-1)!);
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/attendance/leave/9/review", { decision: "reject", reason: "no cover" }));
  });

  it("cancels my pending request through the delete endpoint", async () => {
    render(<LeavePage />, { wrapper: MemoryRouter });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(apiDel).toHaveBeenCalledWith("/api/attendance/leave/2"));
  });

  it("filters my requests by status", () => {
    render(<LeavePage />, { wrapper: MemoryRouter });
    fireEvent.change(screen.getByLabelText("Filter by status"), { target: { value: "PENDING" } });
    expect(screen.getByText("fever")).toBeTruthy();
    expect(screen.queryByText("family trip")).toBeNull();
    expect(screen.queryByText("Rejected: short-staffed that week")).toBeNull();
  });

  it("applies for leave to the create endpoint", async () => {
    render(<LeavePage />, { wrapper: MemoryRouter });
    fireEvent.click(screen.getByRole("button", { name: "Apply for leave" }));
    expect(screen.getByText("A supervisor approves it; approval marks the days on attendance.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Leave type"), { target: { value: "MEDICAL_CLAIM" } });
    expect(screen.getByLabelText("Amount (RM)")).toBeTruthy();
    expect(screen.getByText("Attachments (required)")).toBeTruthy();
    for (const name of ["Upload file", "Photo", "Take photo"]) expect(screen.getByRole("button", { name })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(apiPostForm).not.toHaveBeenCalled();
  });

  it("groups the picker and shows a half day, a claim amount and attachments on my requests", () => {
    render(<LeavePage />, { wrapper: MemoryRouter });
    expect(screen.getAllByText("Annual Leave - AM").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("0.5")).toBeTruthy();
    expect(screen.getByText("RM 85.50")).toBeTruthy();
    expect(screen.getByText("Paid with 2026-12 salary")).toBeTruthy();
    expect(screen.getByRole("button", { name: "PDF 1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Photo 1" }));
    expect(apiBlobUrl).toHaveBeenCalledWith("/api/attendance/leave/2/attachment/0", "image/jpeg");
  });

  it("shows who reviewed a reviewed request", () => {
    render(<LeavePage />, { wrapper: MemoryRouter });
    expect(screen.getAllByText("Sana Khan").length).toBeGreaterThanOrEqual(1);
  });

  it("shows team history for approvers", () => {
    render(<LeavePage />, { wrapper: MemoryRouter });
    expect(screen.getByText("Team history")).toBeTruthy();
    expect(screen.getByText("Ravi Kumar")).toBeTruthy();
    expect(screen.getByText("HCFW0005")).toBeTruthy();
  });

  it("toggles between the list and calendar views", () => {
    render(<LeavePage />, { wrapper: MemoryRouter });
    expect(screen.getByText("My requests")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
    expect(screen.getByText("Sun")).toBeTruthy();
    expect(screen.queryByText("My requests")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(screen.getByText("My requests")).toBeTruthy();
  });
});
