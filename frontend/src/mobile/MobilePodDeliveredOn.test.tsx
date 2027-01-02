import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authedFetch, confirm, who } = vi.hoisted(() => ({
  authedFetch: vi.fn(),
  confirm: vi.fn(async (_ask: { title: string; body?: string }) => true),
  who: { office: true },
}));
vi.mock("../vendor/scm/lib/authed-fetch", () => ({ authedFetch }));
vi.mock("../vendor/scm/lib/dialog-service", () => ({ serviceNotify: vi.fn() }));
vi.mock("../vendor/scm/lib/slip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../vendor/scm/lib/slip")>()),
  uploadFieldPhoto: vi.fn(async ({ file }: { file: File }) => ({ r2Key: `slips/2027/01/${file.name}` })),
}));
vi.mock("../vendor/scm/lib/crew-stop-photos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../vendor/scm/lib/crew-stop-photos")>()),
  listCrewStopPhotos: vi.fn(async () => []),
}));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => confirm }));
vi.mock("../auth/salesAccess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/salesAccess")>()),
  canOperateDeliveryOrders: () => who.office,
  canDriverCompleteDelivery: () => !who.office,
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u-1" }, can: () => false, canAny: () => false, pageAccess: () => "edit" }),
}));
const { POD } = vi.hoisted(() => ({
  POD: {
    deliveryOrder: { id: "do-uuid-1", do_number: "DO-2612-001", debtor_name: "A Customer", status: "LOADED", phone: null, city: null, state: null, customer_state: null },
    items: [{ id: "li-1", description: "Sofa", description2: null, item_code: "SOFA-3", qty: 1 }],
  },
}));
vi.mock("../vendor/scm/lib/delivery-order-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../vendor/scm/lib/delivery-order-queries")>()),
  useMfgDeliveryOrdersPaged: () => ({ data: { deliveryOrders: [POD.deliveryOrder] }, isPending: false, error: null }),
  useMfgDeliveryOrderDetail: (id: string | null) => ({ data: id ? POD : undefined, isPending: false, error: null }),
}));

import { DELIVERY_PROBLEMS_KEY, type DeliveredOnBox } from "../vendor/scm/lib/delivery-problem-queries";
import { MobilePOD } from "./MobilePOD";

type Init = { method?: string; body?: string };
const press = () => (authedFetch.mock.calls as Array<[string, Init | undefined]>).find(([, i]) => i?.method === "PATCH");
const sentDay = () => (JSON.parse(String(press()?.[1]?.body)) as { deliveredOn?: unknown }).deliveredOn;

const PASSED: DeliveredOnBox = { day: null, min: "2026-12-28", max: "2027-01-02", invoiceFrom: "2026-12-26" };
let flow: () => Promise<unknown>;

beforeEach(() => {
  who.office = true;
  flow = async () => ({ activeToday: true, reasons: [], deliveredOn: PASSED });
  confirm.mockClear();
  authedFetch.mockReset();
  authedFetch.mockImplementation(async (url: string, init?: Init) => {
    if (url.endsWith("/problem-flow")) return flow();
    if (url.endsWith("/pod")) return { ...POD, problemFlow: { activeToday: true, reasons: [], deliveredOn: null } };
    if (init?.method === "PATCH") return { deliveryOrder: { id: "do-uuid-1", status: "DELIVERED" } };
    return { issues: [] };
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const openWithoutPhoto = async () => {
  const onDone = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const { container } = render(<QueryClientProvider client={qc}><MobilePOD docNo="DO-2612-001" onBack={vi.fn()} onDone={onDone} /></QueryClientProvider>);
  await waitFor(() => expect(container.querySelector('input[type="file"]')).toBeTruthy());
  const addPhoto = async () => {
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(["jpeg"], "pod.jpg", { type: "image/jpeg" })] } });
    await screen.findByText("Uploaded");
  };
  return { onDone, qc, addPhoto };
};
const open = async () => {
  const page = await openWithoutPhoto();
  await page.addPhoto();
  return page;
};
const stopped = () => screen.queryByRole("alert");
const box = () => screen.findByLabelText("Delivered on") as Promise<HTMLInputElement>;
const deliveredButton = () => screen.getByRole("button", { name: /^(Delivered|Confirm delivered →)$/ }) as HTMLButtonElement;

describe("the office gives the day on the phone's Proof of Delivery", () => {
  it("once the delivery's day has passed, nothing is sent before the day is given; then the day goes with it", async () => {
    const { onDone, qc } = await open();
    qc.setQueryData([...DELIVERY_PROBLEMS_KEY, "the list behind"], { unpressed: [] });
    expect((await box()).value).toBe("");
    fireEvent.click(deliveredButton());
    await waitFor(() => expect(stopped()?.textContent).toBe("Pick the day it was delivered."));
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.change(await box(), { target: { value: "2026/12/29" } });
    expect(stopped()).toBeNull();
    fireEvent.click(deliveredButton());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(confirm.mock.calls[0]![0].body).toMatch(/^Delivered on 2026\/12\/29\. /);
    expect(sentDay()).toBe("2026-12-29");
    expect(qc.getQueryState([...DELIVERY_PROBLEMS_KEY, "the list behind"])?.isInvalidated).toBe(true);
  });

  it("what still stops Delivered is said beside the buttons, and goes as it is given", async () => {
    const { addPhoto } = await openWithoutPhoto();
    await box();
    expect(stopped()).toBeNull();
    fireEvent.click(deliveredButton());
    await waitFor(() => expect(stopped()?.textContent).toBe("Delivered needs at least 1 photo."));
    expect(stopped()!.closest("footer")).toBe(deliveredButton().closest("footer"));
    await addPhoto();
    expect(stopped()?.textContent).toBe("Pick the day it was delivered.");
    fireEvent.click(screen.getByRole("button", { name: "Problem" }));
    expect(stopped()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(stopped()).toBeNull();
    expect(press()).toBeUndefined();
  });

  it("a delivery of today opens on today", async () => {
    flow = async () => ({ activeToday: true, reasons: [], deliveredOn: { ...PASSED, day: "2027-01-02" } });
    const { onDone } = await open();
    expect((await box()).value).toBe("2027/01/02");
    fireEvent.click(deliveredButton());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(sentDay()).toBe("2027-01-02");
  });

  it("Delivered waits for the day's box, and asks for the day when that read failed", async () => {
    flow = () => new Promise(() => {});
    await open();
    expect(screen.queryByTestId("delivered-on")).toBeNull();
    expect(deliveredButton().disabled).toBe(true);
    cleanup();
    flow = async () => { throw new Error("The network is down"); };
    await open();
    expect((await box()).value).toBe("");
    fireEvent.click(deliveredButton());
    await waitFor(() => expect(stopped()?.textContent).toBe("Pick the day it was delivered."));
    expect(press()).toBeUndefined();
  });

  it("the driver is asked no day: the press at the door is the day", async () => {
    who.office = false;
    const { onDone } = await open();
    expect(screen.queryByTestId("delivered-on")).toBeNull();
    fireEvent.click(deliveredButton());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(confirm.mock.calls[0]![0].body).not.toContain("Delivered on");
    expect(sentDay()).toBeNull();
  });
});
