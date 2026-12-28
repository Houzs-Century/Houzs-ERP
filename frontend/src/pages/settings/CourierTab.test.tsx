import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { get, put, success, confirm, caps } = vi.hoisted(() => ({
  get: vi.fn(), put: vi.fn(), success: vi.fn(), confirm: vi.fn(), caps: { "scm.config.write": true },
}));
vi.mock("../../lib/tmsClient", async (original) => ({ ...(await original<typeof import("../../lib/tmsClient")>()), tms: { get, put } }));
vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ user: { capabilities: caps } }) }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success, error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm }) }));

import { TmsError } from "../../lib/tmsClient";
import { CourierTab } from "./CourierTab";

const PG = {
  warehouseId: "pg", code: "PG WAREHOUSE", name: "Penang", isActive: true,
  sender: { name: "Houzs Penang", phone: "0412345678", address: "1 Jalan Contoh", postcode: "11900" },
  deliveryMan: { name: "Ali", phone: "0123456789" }, updatedAt: "2026-12-23T03:15:00.000Z",
};
const EMPTY = Array.from({ length: 7 }, (_, i) => ({
  warehouseId: `w${i}`, code: `W${i}`, name: `Warehouse ${i}`, isActive: true, sender: null, deliveryMan: null, updatedAt: null,
}));

let company: { bookingRetryMinutes: number; updatedAt: string | null };
let warehouses: unknown[];

beforeEach(() => {
  for (const mock of [get, put, success, confirm]) mock.mockReset();
  caps["scm.config.write"] = true;
  company = { bookingRetryMinutes: 60, updatedAt: null };
  warehouses = [...EMPTY, PG];
  get.mockImplementation((path: string) => Promise.resolve(path === "/settings/company" ? company : { warehouses }));
});

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CourierTab /></QueryClientProvider>);

async function openPenang() {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Edit PG WAREHOUSE" }));
  return screen.getByRole("dialog");
}

const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });

describe("CourierTab", () => {
  it("lists the warehouses that are set up first and folds the rest", async () => {
    show();
    await screen.findByText("1 of 8 set up");
    expect(within(screen.getAllByRole("row")[1]!).getByText("PG WAREHOUSE")).toBeTruthy();
    expect(screen.queryByText("W6")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more not set up" }));
    expect(screen.getByText("W6")).toBeTruthy();
  });

  it("saves a warehouse and shows the new details", async () => {
    const dialog = await openPenang();
    put.mockResolvedValue({ ...PG, sender: { ...PG.sender, postcode: "11950" } });
    type(within(dialog).getByLabelText("Postcode"), "11950");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await screen.findByText("1 Jalan Contoh, 11950");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(success).toHaveBeenCalledWith("PG WAREHOUSE saved");
  });

  it("stops at a bad postcode without calling the TMS", async () => {
    const dialog = await openPenang();
    type(within(dialog).getByLabelText("Postcode"), "1190");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText("The postcode must be 5 digits.")).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
  });

  it("does not let the browser cut a pasted detail", async () => {
    const dialog = await openPenang();
    for (const box of within(dialog).getAllByRole("textbox")) expect((box as HTMLInputElement).maxLength).toBe(-1);
  });

  it("keeps the dialog open with the TMS's reason when a save is refused", async () => {
    const dialog = await openPenang();
    put.mockRejectedValue(new TmsError("Sender phone is not a Malaysian number.", { status: 400, code: "invalid_body", transient: false }));
    type(within(dialog).getAllByLabelText("Phone")[0]!, "12");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("Not saved. Sender phone is not a Malaysian number.");
  });

  it("does not claim a save failed when nobody knows", async () => {
    const dialog = await openPenang();
    put.mockRejectedValue(new TmsError("We could not confirm whether it saved.", { status: null, code: null, transient: true }));
    type(within(dialog).getByLabelText("Address"), "2 Jalan Contoh");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("Not confirmed.");
  });

  it("does not overwrite somebody else's change, and loads it on request", async () => {
    const dialog = await openPenang();
    warehouses = [...EMPTY, { ...PG, deliveryMan: { name: "Siti", phone: "0198765432" } }];
    type(within(dialog).getByLabelText("Postcode"), "11950");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    const load = await within(dialog).findByRole("button", { name: "Load the new details" });
    expect((load as HTMLButtonElement).type).toBe("button");
    fireEvent.click(load);
    expect((within(dialog).getAllByLabelText("Name")[1] as HTMLInputElement).value).toBe("Siti");
    expect((within(dialog).getByLabelText("Postcode") as HTMLInputElement).value).toBe("11900");
    expect(put).not.toHaveBeenCalled();
  });

  it("asks before closing with unsaved changes", async () => {
    const dialog = await openPenang();
    confirm.mockResolvedValue(false);
    type(within(dialog).getByLabelText("Postcode"), "11950");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("saves the retry time only from 30 to 1440 minutes", async () => {
    show();
    const box = await screen.findByLabelText("Keep trying a failed booking for");
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    type(box, "20");
    expect(save.disabled).toBe(true);
    put.mockResolvedValue({ bookingRetryMinutes: 90, updatedAt: "2026-12-28T01:00:00.000Z" });
    type(box, "90");
    fireEvent.click(save);
    await waitFor(() => expect(put).toHaveBeenCalledWith("/settings/company", { bookingRetryMinutes: 90 }));
    await waitFor(() => expect((box as HTMLInputElement).value).toBe("90"));
  });

  it("shows why the settings did not load, and tries again", async () => {
    get.mockRejectedValue(new TmsError("Courier is not available yet, please contact IT.", { status: 503, code: "database_not_configured", transient: false }));
    show();
    await waitFor(() => expect(screen.getAllByText(/please contact IT/)).toHaveLength(2));
    get.mockResolvedValue({ warehouses: [PG] });
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[1]!);
    await screen.findByText("1 of 1 set up");
  });

  it("is read-only without the settings right", async () => {
    caps["scm.config.write"] = false;
    show();
    await screen.findByText("PG WAREHOUSE");
    expect(screen.getByText("Read-only view.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Edit|Set up|Save/ })).toBeNull();
    expect((screen.getByLabelText("Keep trying a failed booking for") as HTMLInputElement).disabled).toBe(true);
  });
});
