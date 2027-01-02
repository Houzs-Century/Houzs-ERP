/* An SO row's drawer takes the POD upload too (owner, 2026-11-17: every job can
 * take a POD upload): on the road it is the DO's own POD flip, delivered it
 * appends to the DO's POD, a draft or cancelled DO takes none. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Flow = {
  activeToday: boolean; reasons: { code: string; label: string; needsNote: boolean; active: boolean; sortOrder: number }[];
  deliveredOn: { day: string | null; min: string | null; max: string; invoiceFrom: string | null } | null;
};
const { authedFetch, mutateAsync, clear, report, state } = vi.hoisted(() => ({
  authedFetch: vi.fn(async () => ({})),
  mutateAsync: vi.fn(async () => ({})),
  clear: vi.fn(),
  report: vi.fn(async () => ({})),
  state: { flow: undefined as Flow | undefined, flowFailed: false, issues: [] as { holds_invoice: boolean; resolution: string | null }[] },
}));
vi.mock("../../vendor/scm/lib/authed-fetch", () => ({ authedFetch }));
vi.mock("../../vendor/scm/lib/delivery-problem-queries", async (orig) => ({
  ...(await orig<typeof import("../../vendor/scm/lib/delivery-problem-queries")>()),
  useDoProblemFlow: (ref: string | null) => ({ data: ref ? state.flow : undefined, isError: state.flowFailed }),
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

import { DELIVERY_PROBLEMS_KEY } from "../../vendor/scm/lib/delivery-problem-queries";
import { DoPodUpload } from "./DoPodUpload";

const renderIt = (status: string, extra: Record<string, unknown> = {}, qc = new QueryClient()) =>
  render(
    <QueryClientProvider client={qc}>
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

const TODAY = "2027-01-02";
const BOX = { day: TODAY, min: "2026-12-28", max: TODAY, invoiceFrom: "2026-12-26" };
const flowOf = (over: Partial<Flow> = {}): Flow => ({ activeToday: false, reasons: [], deliveredOn: BOX, ...over });
const press = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

beforeEach(() => { state.flow = flowOf(); state.flowFailed = false; state.issues = []; });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("DoPodUpload", () => {
  it("a DO on the road is marked delivered through its own POD flip, with every photo", async () => {
    renderIt("DISPATCHED");
    fireEvent.click(screen.getByRole("button", { name: "Mark delivered with these photos" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({
      id: "do-1", status: "DELIVERED", evidence: { podKey: "slips/a.jpg", podKeys: ["slips/a.jpg", "slips/b.jpg"], deliveredOn: TODAY },
    }));
    expect(authedFetch).not.toHaveBeenCalled();
    await waitFor(() => expect(clear).toHaveBeenCalled());
  });

  it("the Delivery Problems list is read again after the press", async () => {
    const qc = new QueryClient();
    qc.setQueryData([...DELIVERY_PROBLEMS_KEY, "the list"], { unpressed: [] });
    renderIt("LOADED", {}, qc);
    fireEvent.click(press("Mark delivered with these photos"));
    await waitFor(() => expect(qc.getQueryState([...DELIVERY_PROBLEMS_KEY, "the list"])?.isInvalidated).toBe(true));
  });

  it("once the delivery's day has passed, the day has to be given, and goes with the press", async () => {
    state.flow = flowOf({ deliveredOn: { ...BOX, day: null } });
    renderIt("LOADED");
    expect(screen.getByText("Pick the day it was delivered.")).toBeTruthy();
    expect(press("Mark delivered with these photos").disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Delivered on"), { target: { value: "2026/12/27" } });
    expect(screen.getByText("Pick a day from 2026/12/28 to 2027/01/02.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Delivered on"), { target: { value: "2027/01/03" } });
    expect(screen.getByText("Pick a day from 2026/12/28 to 2027/01/02.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Delivered on"), { target: { value: "2026/12/29" } });
    expect(screen.getByText("The day the customer got the goods. The sales invoice is dated by it.")).toBeTruthy();
    fireEvent.click(press("Mark delivered on 2026/12/29 with these photos"));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({
      id: "do-1", status: "DELIVERED", evidence: expect.objectContaining({ deliveredOn: "2026-12-29" }),
    })));
  });

  it("text that is no date empties the box: the day sent is always the day shown", () => {
    renderIt("LOADED");
    const day = screen.getByLabelText("Delivered on") as HTMLInputElement;
    expect(day.value).toBe("2027/01/02");
    fireEvent.change(day, { target: { value: "29 Dec" } });
    fireEvent.blur(day);
    expect(day.value).toBe("");
    expect(screen.getByText("Pick the day it was delivered.")).toBeTruthy();
    expect(press("Mark delivered with these photos").disabled).toBe(true);
  });

  it("says so when no sales invoice follows a day before the flow started", () => {
    state.flow = flowOf({ deliveredOn: { ...BOX, min: "2026-12-20" } });
    renderIt("LOADED");
    fireEvent.change(screen.getByLabelText("Delivered on"), { target: { value: "2026/12/25" } });
    expect(screen.getByText("No sales invoice follows by itself for a delivery before 2026/12/26. Ask Finance to raise it.")).toBeTruthy();
    expect(press("Mark delivered on 2026/12/25 with these photos").disabled).toBe(false);
  });

  it("waits for the day's box, and asks for the day when that read failed: today is never taken unseen", () => {
    state.flow = undefined;
    renderIt("LOADED");
    expect(screen.queryByTestId("delivered-on")).toBeNull();
    expect(press("Mark delivered with these photos").disabled).toBe(true);
    cleanup();
    state.flowFailed = true;
    renderIt("LOADED");
    expect((screen.getByLabelText("Delivered on") as HTMLInputElement).value).toBe("");
    expect(press("Mark delivered with these photos").disabled).toBe(true);
  });

  it("a crew's own screen has no day to give", async () => {
    state.flow = flowOf({ deliveredOn: null });
    renderIt("DISPATCHED");
    expect(screen.queryByTestId("delivered-on")).toBeNull();
    fireEvent.click(press("Mark delivered with these photos"));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ evidence: expect.objectContaining({ deliveredOn: null }) })));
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
    state.flow = flowOf({ activeToday: true, reasons: REASONS });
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
    state.flow = flowOf({ activeToday: true, reasons: REASONS });
    renderIt("DISPATCHED", { do_number: "DO-1" });
    fireEvent.click(screen.getByRole("button", { name: "Problem" }));
    fireEvent.click(screen.getByLabelText("Other"));
    expect(screen.getByText('Describe the problem when you tick "Other".')).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send to Operation" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText("Describe the problem (required for Other)"), { target: { value: "Wrong colour" } });
    expect((screen.getByRole("button", { name: "Send to Operation" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("while a Problem waits for Operation the delivery cannot be marked delivered here", () => {
    state.flow = flowOf({ activeToday: true, reasons: REASONS });
    state.issues = [{ holds_invoice: true, resolution: null }];
    renderIt("DISPATCHED");
    expect(screen.getByTestId("do-pod-awaiting-operation")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Delivery Problems" }).getAttribute("href")).toBe("/scm/driver-problems");
    expect(screen.queryByRole("button", { name: "Mark delivered with these photos" })).toBeNull();
  });

  it("a decided Problem leaves the upload as it was", () => {
    state.flow = flowOf({ activeToday: true, reasons: REASONS });
    state.issues = [{ holds_invoice: true, resolution: "rescheduled" }];
    renderIt("DISPATCHED");
    expect(screen.getByRole("button", { name: "Mark delivered with these photos" })).toBeTruthy();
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
