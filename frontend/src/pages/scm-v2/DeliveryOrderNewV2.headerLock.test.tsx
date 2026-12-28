/* The DESKTOP Delivery Order edit form reads the same header-lock rule the
 * server refuses on (vendor/shared/do-header-lock.ts, owner ruling 2026-09-14)
 * and sends its header through the same shared body builder the phone uses
 * (vendor/scm/lib/do-header-form.ts).
 *
 * FAILS ON THE PRE-FIX CODE — the form left every field editable on a DO that
 * already had a Sales Invoice, and re-sent the whole header on save.
 *
 * Mounts the REAL page at the real edit URL. Faked: authedFetch (the requests
 * are the assertions) and the two dialog hooks.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock("../../vendor/scm/lib/authed-fetch", async (orig) => ({
  ...(await orig<typeof import("../../vendor/scm/lib/authed-fetch")>()),
  authedFetch,
}));
vi.mock("../../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => vi.fn() }));
vi.mock("../../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, permissions: ["*"] }, can: () => true, pageAccess: () => "full" }),
}));

import { DeliveryOrderNewV2 } from "./DeliveryOrderNewV2";
import { DO_HEADER_LOCKED_NOTICE } from "../../vendor/scm/lib/do-header-form";

afterEach(cleanup);

const DOO = {
  id: "do-1", do_number: "DO-2609-001", status: "DISPATCHED", so_doc_no: "",
  debtor_name: "Alice", debtor_code: "C-1", phone: "+60123456789", email: "a@x.test",
  address1: "1 Jalan Lama", address2: "", customer_state: "Selangor", city: "Petaling Jaya",
  postcode: "46000", sales_location: "PJ", do_date: "2026-09-01", driver_name: "Ali",
  vehicle: "WXX 1", expected_delivery_at: "2026-09-03", customer_delivery_date: "2026-09-02",
  note: "old note", salesperson_id: "", has_children: true,
};
let detail: Record<string, unknown> = DOO;
const MATTRESS = { id: "it-1", item_code: "MAT-1", item_group: "mattress", description: "Mattress", qty: 1 };
let items: Array<Record<string, unknown>> = [MATTRESS];

beforeEach(() => {
  detail = { ...DOO };
  items = [MATTRESS];
  authedFetch.mockReset();
  authedFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method === "GET" && url === "/delivery-orders-mfg/do-1") {
      return { deliveryOrder: detail, items };
    }
    if (url.startsWith("/staff/pickable")) return { staff: [] };
    if (url.startsWith("/localities")) return { localities: [] };
    return {};
  });
});

const mount = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/scm/delivery-orders/new?edit=do-1"]}>
        <DeliveryOrderNewV2 />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return qc;
};
const byValue = (v: string) => screen.getByDisplayValue(v) as HTMLInputElement;

describe("DeliveryOrderNewV2 edit — a DO with a live Sales Invoice (owner ruling 2026-09-14)", () => {
  it("says why, disables the locked fields, leaves driver / vehicle open, and sends only the open fields", async () => {
    mount();
    await waitFor(() => expect(byValue("1 Jalan Lama")).toBeTruthy());
    expect(screen.getByText(DO_HEADER_LOCKED_NOTICE)).toBeTruthy();
    for (const v of ["Alice", "1 Jalan Lama", "a@x.test", "old note"]) {
      expect(byValue(v).disabled, `${v} should be locked`).toBe(true);
    }
    for (const v of ["Ali", "WXX 1"]) expect(byValue(v).disabled, `${v} should stay open`).toBe(false);

    await userEvent.clear(byValue("WXX 1"));
    await userEvent.type(screen.getByPlaceholderText("Lorry plate no."), "VBB 2");
    await userEvent.click(screen.getAllByRole("button", { name: "Save changes" })[0]);
    await waitFor(() => expect(authedFetch.mock.calls.some(([u, i]) => u === "/delivery-orders-mfg/do-1" && (i as RequestInit | undefined)?.method === "PATCH")).toBe(true));
    const [, init] = authedFetch.mock.calls.find(([u, i]) => u === "/delivery-orders-mfg/do-1" && (i as RequestInit | undefined)?.method === "PATCH")!;
    const body = JSON.parse(String((init as RequestInit).body));
    expect(Object.keys(body).sort()).toEqual(["driverName", "expectedDeliveryAt", "vehicle"]);
    expect(body.vehicle).toBe("VBB 2");
  });

  it("an open DO keeps every field editable", async () => {
    detail = { ...DOO, has_children: false };
    mount();
    await waitFor(() => expect(byValue("1 Jalan Lama")).toBeTruthy());
    expect(screen.queryByText(DO_HEADER_LOCKED_NOTICE)).toBeNull();
    for (const v of ["Alice", "1 Jalan Lama", "a@x.test", "old note", "Ali"]) expect(byValue(v).disabled, v).toBe(false);
  });
});

describe("DeliveryOrderNewV2 edit — a postage DO with a courier order (Houzs-TMS D17)", () => {
  const REASON = "DO-2609-001 has a courier order (MY123). Cancel the courier order first.";

  it("says why, disables what is in the parcel, and saves the rest", async () => {
    detail = { ...DOO, status: "DRAFT", has_children: false, courier_lock: REASON };
    mount();
    await waitFor(() => expect(byValue("1 Jalan Lama")).toBeTruthy());
    expect(screen.getAllByText(REASON).length).toBeGreaterThan(0);
    for (const v of ["Alice", "1 Jalan Lama"]) expect(byValue(v).disabled, `${v} should be locked`).toBe(true);
    for (const v of ["a@x.test", "old note"]) expect(byValue(v).disabled, `${v} should stay open`).toBe(false);
    expect((screen.getByRole("button", { name: "From Sales Order" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTitle("Remove this line") as HTMLButtonElement).disabled).toBe(true);

    await userEvent.clear(byValue("old note"));
    await userEvent.type(screen.getByPlaceholderText(/Internal notes/), "call first");
    await userEvent.click(screen.getAllByRole("button", { name: "Save changes" })[0]);
    const patched = () => authedFetch.mock.calls.find(([u, i]) => u === "/delivery-orders-mfg/do-1" && (i as RequestInit | undefined)?.method === "PATCH");
    await waitFor(() => expect(patched()).toBeTruthy());
    const body = JSON.parse(String((patched()![1] as RequestInit).body));
    expect(body.note).toBe("call first");
    for (const key of ["debtorName", "phone", "address1", "address2", "customerState", "city", "postcode"]) expect(body).not.toHaveProperty(key);
  });

  it("sends an address typed before the courier order came, so the server refuses it instead of the form dropping it", async () => {
    detail = { ...DOO, status: "DRAFT", has_children: false };
    const qc = mount();
    await waitFor(() => expect(byValue("1 Jalan Lama")).toBeTruthy());
    await userEvent.clear(byValue("1 Jalan Lama"));
    await userEvent.type(screen.getByPlaceholderText("Unit, street, area"), "9 Jalan Baru");
    detail = { ...detail, courier_lock: REASON };
    await qc.invalidateQueries();
    await waitFor(() => expect(byValue("9 Jalan Baru").disabled).toBe(true));
    await userEvent.click(screen.getAllByRole("button", { name: "Save changes" })[0]);
    const patched = () => authedFetch.mock.calls.find(([u, i]) => u === "/delivery-orders-mfg/do-1" && (i as RequestInit | undefined)?.method === "PATCH");
    await waitFor(() => expect(patched()).toBeTruthy());
    const body = JSON.parse(String((patched()![1] as RequestInit).body));
    expect(body.address1).toBe("9 Jalan Baru");
    expect(body).not.toHaveProperty("debtorName");
  });

  it.each([
    ["the courier order came", { courier_lock: REASON }],
    ["a colleague confirmed the DO", { status: "LOADED" }],
  ])("a height the form filled in by itself is not sent as an edit after %s", async (_what, change) => {
    detail = { ...DOO, status: "DRAFT", has_children: false };
    items = [{ id: "it-1", item_code: "BED-1", item_group: "bedframe", description: "Bed", qty: 1, variants: { gap: '10"', divanHeight: '8"', legHeight: '2"' } }];
    const qc = mount();
    await waitFor(() => expect(byValue("old note")).toBeTruthy());
    detail = { ...detail, ...change };
    await qc.invalidateQueries();
    await userEvent.type(byValue("old note"), " 2");
    await userEvent.click(screen.getAllByRole("button", { name: "Save changes" })[0]);
    const patched = () => authedFetch.mock.calls.find(([u, i]) => u === "/delivery-orders-mfg/do-1/items/it-1" && (i as RequestInit | undefined)?.method === "PATCH");
    await waitFor(() => expect(patched()).toBeTruthy());
    const body = JSON.parse(String((patched()![1] as RequestInit).body));
    for (const key of ["itemCode", "itemGroup", "variants"]) expect(body).not.toHaveProperty(key);
  });

  it("keeps the product of a charge line, so it cannot turn into goods, while its quantity stays open", async () => {
    detail = { ...DOO, status: "DRAFT", has_children: false, courier_lock: REASON };
    items = [MATTRESS, { id: "it-2", item_code: "SVC-TRANSPORT", item_group: "service", description: "Transport", qty: 3 }];
    mount();
    const product = await screen.findByRole("button", { name: "Transport" });
    expect((product as HTMLButtonElement).disabled).toBe(true);
    expect(byValue("3").disabled).toBe(false);
    expect(screen.getAllByTitle("Remove this line").map((b) => (b as HTMLButtonElement).disabled)).toEqual([true, false]);
  });
});

describe("DeliveryOrderNewV2 edit — an address line over 150 characters", () => {
  it("keeps the whole pasted text, says it is too long, and sends nothing until it fits", async () => {
    detail = { ...DOO, has_children: false };
    mount();
    await waitFor(() => expect(byValue("1 Jalan Lama")).toBeTruthy());
    const line1 = byValue("1 Jalan Lama");
    await userEvent.clear(line1);
    await userEvent.click(line1);
    await userEvent.paste("a".repeat(153));
    expect(line1.value).toHaveLength(153);
    expect(screen.getByRole("alert").textContent).toContain("Address line 1 has 153 characters. The limit is 150.");
    const save = screen.getAllByRole("button", { name: /save/i })[0]!;
    await userEvent.click(save);
    const writes = () => authedFetch.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "PATCH");
    expect(writes()).toHaveLength(0);
    await userEvent.type(line1, "{Backspace}{Backspace}{Backspace}");
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(save);
    await waitFor(() => expect(writes().filter(([url]) => url === "/delivery-orders-mfg/do-1")).toHaveLength(1));
  });
});
