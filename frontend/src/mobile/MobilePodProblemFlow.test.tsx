import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock("../vendor/scm/lib/authed-fetch", () => ({ authedFetch }));
vi.mock("../vendor/scm/lib/dialog-service", () => ({ serviceNotify: vi.fn() }));
vi.mock("../vendor/scm/lib/slip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../vendor/scm/lib/slip")>()),
  uploadSlipFull: vi.fn(async ({ file }: { file: File }) => ({ r2Key: `slips/2026/12/${file.name}` })),
  uploadFieldPhoto: vi.fn(async ({ file }: { file: File }) => ({ r2Key: `slips/2026/12/${file.name}` })),
}));
vi.mock("../vendor/scm/lib/crew-stop-photos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../vendor/scm/lib/crew-stop-photos")>()),
  listCrewStopPhotos: vi.fn(async () => []),
}));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("../auth/salesAccess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/salesAccess")>()),
  canOperateDeliveryOrders: () => true,
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u-1" }, can: () => true, canAny: () => false, pageAccess: () => "write" }),
}));
vi.mock("../vendor/scm/lib/delivery-order-queries", async (importOriginal) => {
  const real = await importOriginal<typeof import("../vendor/scm/lib/delivery-order-queries")>();
  return {
    ...real,
    useMfgDeliveryOrdersPaged: () => ({
      data: { deliveryOrders: [{ id: "do-uuid-1", do_number: "DO-2612-001", status: "DISPATCHED" }] },
      isPending: false, error: null,
    }),
    useMfgDeliveryOrderDetail: () => ({
      data: {
        deliveryOrder: { id: "do-uuid-1", do_number: "DO-2612-001", debtor_name: "A Customer", status: "DISPATCHED", phone: null, city: null, state: null, customer_state: null },
        items: [{ id: "li-1", description: "Sofa", description2: null, item_code: "SOFA-3", qty: 1 }],
      },
      isPending: false, error: null,
    }),
  };
});

import { MobilePOD } from "./MobilePOD";
import { DEFAULT_PROBLEM_REASONS } from "../vendor/scm/lib/delivery-problem-queries";

type Init = { method?: string; body?: string };
const calls = () => authedFetch.mock.calls as Array<[string, Init | undefined]>;
const sent = (suffix: string) => calls().find(([u, i]) => u.endsWith(suffix) && (i?.method === "POST" || i?.method === "PATCH"));

const REASONS = [
  ...DEFAULT_PROBLEM_REASONS,
  { code: "lorry_broke", label: "Lorry broke down", needsNote: true, active: true, sortOrder: 70 },
  { code: "old_reason", label: "Old reason", needsNote: false, active: false, sortOrder: 80 },
];
let issues: unknown[] = [];

beforeEach(() => {
  issues = [];
  authedFetch.mockReset();
  authedFetch.mockImplementation(async (url: string, init?: Init) => {
    if (url.endsWith("/problem-flow")) return { activeToday: true, reasons: REASONS };
    if (url.endsWith("/delivery-issue")) return { issue: { id: "iss-1", assr_case_id: null, assr_no: null } };
    if (url.endsWith("/delivery-issues")) return { issues };
    if (init?.method === "PATCH") return { deliveryOrder: { id: "do-uuid-1", status: "DELIVERED" } };
    return {};
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const wrap = () => {
  const onDone = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const r = render(<QueryClientProvider client={qc}><MobilePOD docNo="DO-2612-001" onBack={vi.fn()} onDone={onDone} /></QueryClientProvider>);
  return { ...r, onDone };
};
const jpeg = (name: string) => new File(["jpeg"], name, { type: "image/jpeg" });

describe("MobilePOD with the delivery to invoice flow on", () => {
  it("offers Delivered and Problem instead of the old confirm", async () => {
    wrap();
    expect(await screen.findByRole("button", { name: "Delivered" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Problem" })).toBeTruthy();
    expect(screen.queryByText("Confirm delivered →")).toBeNull();
    expect(screen.queryByText("Delivered with issue")).toBeNull();
  });

  it("Delivered needs at least one photo", async () => {
    wrap();
    fireEvent.click(await screen.findByRole("button", { name: "Delivered" }));
    expect(await screen.findByText("Delivered needs at least 1 photo.")).toBeTruthy();
    expect(sent("/status")).toBeUndefined();
  });

  it("Delivered with a photo saves the delivery and reports nothing", async () => {
    const { container, onDone } = wrap();
    await screen.findByRole("button", { name: "Delivered" });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [jpeg("pod.jpg")] } });
    await screen.findByText("Uploaded");
    fireEvent.click(screen.getByRole("button", { name: "Delivered" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(JSON.parse(sent("/status")![1]!.body!).status).toBe("DELIVERED");
    expect(sent("/delivery-issue")).toBeUndefined();
  });

  it("Problem sends the ticked company reasons to Operation without a photo and leaves the delivery undelivered", async () => {
    const { onDone } = wrap();
    fireEvent.click(await screen.findByRole("button", { name: "Problem" }));
    const form = within(screen.getByTestId("pod-problem-form"));
    expect(form.getByText("Photos (optional)")).toBeTruthy();
    expect(form.getByText("Operation decides what happens next.")).toBeTruthy();
    expect(form.queryByLabelText("Old reason")).toBeNull();
    fireEvent.click(form.getByLabelText("Not delivered, goods back on lorry"));
    fireEvent.click(screen.getByRole("button", { name: "Send to Operation" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const [url, init] = sent("/delivery-issue")!;
    expect(url).toBe("/delivery-orders-mfg/DO-2612-001/delivery-issue");
    expect(JSON.parse(init!.body!)).toEqual({ kinds: ["not_delivered"], note: null, photoKeys: [] });
    expect(sent("/status")).toBeUndefined();
  });

  it("a reason that needs a note is refused without one", async () => {
    wrap();
    fireEvent.click(await screen.findByRole("button", { name: "Problem" }));
    fireEvent.click(within(screen.getByTestId("pod-problem-form")).getByLabelText("Lorry broke down"));
    fireEvent.click(screen.getByRole("button", { name: "Send to Operation" }));
    expect(await screen.findByText('Describe the problem when you tick "Lorry broke down".')).toBeTruthy();
    expect(sent("/delivery-issue")).toBeUndefined();
  });

  it("an undecided Problem stops the driver: Operation decides", async () => {
    issues = [{
      id: "iss-2", delivery_order_id: "do-uuid-1", do_number: "DO-2612-001", so_doc_no: "HC-SO-1",
      source_type: null, source_id: null, leg: null, kinds: ["not_delivered"], labels: ["Not delivered, goods back on lorry"], note: null,
      photo_keys: [], assr_case_id: null, assr_no: null, reported_by: 1, reported_at: "2026-12-18T02:00:00Z",
      holds_invoice: true, resolution: null,
    }];
    wrap();
    expect(await screen.findByTestId("pod-awaiting-operation")).toBeTruthy();
    const card = screen.getByTestId("delivery-issues");
    expect(within(card).getByText("Problem reported")).toBeTruthy();
    expect(within(card).getByText("Not delivered yet: waiting for Operation to decide")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delivered" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Problem" })).toBeNull();
  });
});
