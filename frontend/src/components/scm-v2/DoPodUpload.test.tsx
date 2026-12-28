/* An SO row's drawer takes the POD upload too (owner, 2026-11-17: every job can
 * take a POD upload): on the road it is the DO's own POD flip, delivered it
 * appends to the DO's POD, a draft or cancelled DO takes none. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

type Flow = { activeToday: boolean; reasons: { code: string; label: string; needsNote: boolean; active: boolean; sortOrder: number }[] };
const { authedFetch, mutateAsync, clear, report, state } = vi.hoisted(() => ({
  authedFetch: vi.fn(async () => ({})),
  mutateAsync: vi.fn(async () => ({})),
  clear: vi.fn(),
  report: vi.fn(async () => ({})),
  state: { flow: null as Flow | null, issues: [] as { holds_invoice: boolean; resolution: string | null }[] },
}));
vi.mock("../../vendor/scm/lib/authed-fetch", () => ({ authedFetch }));
vi.mock("../../vendor/scm/lib/delivery-problem-queries", async (orig) => ({
  ...(await orig<typeof import("../../vendor/scm/lib/delivery-problem-queries")>()),
  useDoProblemFlow: (ref: string | null) => ({ data: ref ? state.flow : undefined }),
}));
vi.mock("../../vendor/scm/lib/delivery-issue-queries", async (orig) => ({
  ...(await orig<typeof import("../../vendor/scm/lib/delivery-issue-queries")>()),
  useDoDeliveryIssues: (id: string | null) => ({ data: id ? state.issues : undefined }),
  reportDoDeliveryIssue: report,
}));
vi.mock("../../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("../../vendor/scm/lib/delivery-order-queries", () => ({ useUpdateMfgDeliveryOrderStatus: () => ({ mutateAsync }) }));
vi.mock("../../vendor/scm/lib/slip", () => ({
  fieldPhotoContext: (s: { doId: string }) => `do:${s.doId}`,
  uploadFieldPhoto: vi.fn(),
}));
vi.mock("../../lib/fieldPhotos", () => ({
  serverFieldPhotoRestore: () => null,
  useFieldPhotos: () => ({
    photos: [{ id: "1" }, { id: "2" }],
    gate: () => ({ ok: true, keys: ["slips/a.jpg", "slips/b.jpg"] }),
    clear,
  }),
}));
vi.mock("../FieldPhotos", () => ({ FieldPhotos: () => null }));

import { DO_STATUSES, doHasArrived } from "../../vendor/shared/do-shipped-states";
import { DoPodUpload } from "./DoPodUpload";

const renderIt = (status: string, extra: Record<string, unknown> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <DoPodUpload h={{ id: "do-1", status, pod_photo_keys: [], ...extra }} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

const REASONS: Flow["reasons"] = [
  { code: "not_home", label: "Customer not at home", needsNote: false, active: true, sortOrder: 1 },
  { code: "other", label: "Other", needsNote: true, active: true, sortOrder: 9 },
  { code: "old", label: "Switched off reason", needsNote: false, active: false, sortOrder: 5 },
];

afterEach(() => { cleanup(); vi.clearAllMocks(); state.flow = null; state.issues = []; });

describe("DoPodUpload", () => {
  it("a DO on the road is marked delivered through its own POD flip, with every photo", async () => {
    renderIt("DISPATCHED");
    fireEvent.click(screen.getByRole("button", { name: "Mark delivered with these photos" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({
      id: "do-1", status: "DELIVERED", evidence: { podKey: "slips/a.jpg", podKeys: ["slips/a.jpg", "slips/b.jpg"] },
    }));
    expect(authedFetch).not.toHaveBeenCalled();
    await waitFor(() => expect(clear).toHaveBeenCalled());
  });

  it("a delivered DO appends the photos to its POD and moves nothing", async () => {
    renderIt("DELIVERED", { pod_photo_keys: ["slips/crew.jpg"] });
    fireEvent.click(screen.getByRole("button", { name: "Add 2 photos" }));
    await waitFor(() => expect(authedFetch).toHaveBeenCalledWith("/delivery-orders-mfg/do-1/pod-photos", {
      method: "POST", body: JSON.stringify({ photoKeys: ["slips/a.jpg", "slips/b.jpg"] }),
    }));
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("shows the server's refusal", async () => {
    authedFetch.mockRejectedValueOnce(new Error("At most 40 photos."));
    renderIt("DELIVERED");
    fireEvent.click(screen.getByRole("button", { name: "Add 2 photos" }));
    expect(await screen.findByText("At most 40 photos.")).toBeTruthy();
  });

  it("with the flow off the office records a failed stop as not delivered, with a reason and a re-attempt date (TMS feature 5)", async () => {
    renderIt("DISPATCHED", { do_number: "DO-1" });
    expect(screen.queryByRole("button", { name: "Problem" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Not delivered" }));
    expect(screen.getByText("The delivery order stays open for the next attempt.")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Customer not home"));
    fireEvent.change(screen.getByLabelText("Re-attempt date"), { target: { value: "2099/01/05" } });
    fireEvent.click(screen.getByRole("button", { name: "Record not delivered" }));
    await waitFor(() => expect(report).toHaveBeenCalledWith(
      "DO-1", { kinds: ["customer_not_home"], note: "", photos: [], reattemptDate: "2099-01-05" }, expect.any(Array),
    ));
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("a delivered DO offers no Not delivered button", () => {
    renderIt("DELIVERED");
    expect(screen.queryByRole("button", { name: "Not delivered" })).toBeNull();
  });

  it("with the flow on, the office may send a Problem instead, from the switched-on reasons", async () => {
    state.flow = { activeToday: true, reasons: REASONS };
    renderIt("DISPATCHED", { do_number: "DO-1" });
    expect(screen.getByText(/Delivered needs at least 1 photo/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Problem" }));
    expect(screen.getByTestId("do-pod-problem-form")).toBeTruthy();
    expect(screen.queryByText("Switched off reason")).toBeNull();
    const send = screen.getByRole("button", { name: "Send to Operation" });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Customer not at home"));
    fireEvent.click(send);
    await waitFor(() => expect(report).toHaveBeenCalledWith("DO-1", { kinds: ["not_home"], note: "", photos: [], reattemptDate: "" }, REASONS));
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("a reason that needs a note holds the send until the note is written", () => {
    state.flow = { activeToday: true, reasons: REASONS };
    renderIt("DISPATCHED", { do_number: "DO-1" });
    fireEvent.click(screen.getByRole("button", { name: "Problem" }));
    fireEvent.click(screen.getByLabelText("Other"));
    expect(screen.getByText('Describe the problem when you tick "Other".')).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send to Operation" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText("Describe the problem (required for Other)"), { target: { value: "Wrong colour" } });
    expect((screen.getByRole("button", { name: "Send to Operation" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("while a Problem waits for Operation the delivery cannot be marked delivered here", () => {
    state.flow = { activeToday: true, reasons: REASONS };
    state.issues = [{ holds_invoice: true, resolution: null }];
    renderIt("DISPATCHED");
    expect(screen.getByTestId("do-pod-awaiting-operation")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Delivery Problems" }).getAttribute("href")).toBe("/scm/driver-problems");
    expect(screen.queryByRole("button", { name: "Mark delivered with these photos" })).toBeNull();
  });

  it("a decided Problem leaves the upload as it was", () => {
    state.flow = { activeToday: true, reasons: REASONS };
    state.issues = [{ holds_invoice: true, resolution: "rescheduled" }];
    renderIt("DISPATCHED");
    expect(screen.getByRole("button", { name: "Mark delivered with these photos" })).toBeTruthy();
  });

  it.each(DO_STATUSES.filter((s) => s !== "CANCELLED" && !doHasArrived(s)))("a %s postage DO offers no button and says the courier moves it", (status) => {
    renderIt(status, { delivery_type: "POSTAGE" });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/This is a postage Delivery Order/)).toBeTruthy();
  });

  it("a draft is confirmed first, and a cancelled DO takes no POD", () => {
    renderIt("DRAFT");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/Confirm the delivery order first/)).toBeTruthy();
    cleanup();
    renderIt("CANCELLED");
    expect(screen.getByText(/cancelled; it takes no POD/)).toBeTruthy();
  });
});
