import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TRIP_RATES } from "../../vendor/shared/hr-trip-pay";
import type { TripPayResponse, TripPersonPay, TripRowOut } from "./hrApi";

const h = vi.hoisted(() => ({ put: vi.fn(), patch: vi.fn(), post: vi.fn(), data: null as unknown }));

const PERSON: TripPersonPay = {
  employeeId: 7,
  empNo: "ZZ0007",
  name: "Test Helper",
  drove: false,
  helped: true,
  commission: { lines: [], baseSen: 0, missedDays: 0, cutBps: 0, amountSen: 0 },
  lines: [],
  allowanceSen: 24_000,
  jobAllowanceSen: 0,
  outstationSen: 24_000,
  overnightSen: 0,
  totalSen: 24_000,
  missed: null,
  handSet: null,
};
const ROW: TripRowOut = {
  id: 3,
  source: "PLANNING",
  tripDate: "2026-11-23",
  docNo: "ZZ-DISMANTLE",
  transferTo: "",
  refNo: "",
  kind: "FAIR",
  jobType: "DISMANTLE",
  eventType: "ROADSHOW",
  localTotalSen: 0,
  allowanceOverrideSen: null,
  overnightOverrideSen: null,
  state: "Selangor",
  postcode: "",
  lorryPlate: "ZZ1",
  hrEdited: false,
  sourceMissing: false,
  planning: { status: "SAME", differs: [] },
  rev: "r1",
  checkedAt: null,
  checkedBy: null,
  changes: [],
  pay: { tripOfDay: 1, sameJob: false, allowanceSen: 0, outstationSen: 0, overnightSen: 0 },
  driver1: { name: "DRIVER", employeeId: 1 },
  driver2: { name: "", employeeId: null },
  helper1: { name: "HELPER", employeeId: 7 },
  helper2: { name: "", employeeId: null },
  matched: { driver1: 1, helper1: 7 },
};
const month = (over: Partial<TripPayResponse> = {}): TripPayResponse => ({
  month: "2026-12",
  first: "2026-11-23",
  last: "2026-12-22",
  locked: false,
  rates: DEFAULT_TRIP_RATES,
  rows: [ROW],
  people: [PERSON],
  unmatched: [],
  totals: { commissionSen: 0, allowanceSen: 24_000, jobAllowanceSen: 0, outstationSen: 24_000, overnightSen: 0 },
  sources: ["PLANNING"],
  planningReadAt: null,
  canManage: true,
  ...over,
});

vi.mock("../../api/client", () => ({ api: { get: vi.fn(), post: h.post, del: vi.fn(), put: h.put, patch: h.patch } }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock("./HrPageHeader", () => ({ HrPageHeader: () => null }));
vi.mock("./hrApi", async (orig) => ({ ...(await orig<object>()), useTripPay: () => ({ data: h.data, loading: false, error: null, reload: vi.fn() }) }));

import { TripPayTab } from "./TripPayTab";

const open = (at = "") =>
  render(
    <MemoryRouter initialEntries={[`/hr?month=2026-12${at}`]}>
      <TripPayTab />
    </MemoryRouter>,
  );

beforeEach(() => {
  h.data = month();
  h.put.mockResolvedValue({ ok: true });
  h.patch.mockResolvedValue({ ok: true });
  h.post.mockResolvedValue({ ok: true, done: 1, skipped: 0 });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Trip Pay hand-set amounts (owner 2026-12-25)", () => {
  it("the summary pencil saves the typed amount and leaves blank ones as worked out", async () => {
    open();
    fireEvent.click(screen.getAllByLabelText("Edit Test Helper")[0]);
    fireEvent.change(screen.getByLabelText(/^Overnight \(RM\)/), { target: { value: "50" } });
    fireEvent.click(screen.getByText("Save amounts"));
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    expect(h.put).toHaveBeenCalledWith("/api/hr/trip-pay/amounts", {
      employeeId: 7,
      month: "2026-12",
      commissionSen: null,
      jobAllowanceSen: null,
      outstationSen: null,
      overnightSen: 5000,
      note: "",
    });
  });

  it("the row drawer saves an overnight amount per person", async () => {
    open("&view=trips&filter=all");
    fireEvent.click(screen.getAllByLabelText("Edit row")[0]);
    fireEvent.change(screen.getByLabelText(/^Overnight per person/), { target: { value: "80" } });
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(h.patch).toHaveBeenCalledTimes(1));
    expect(h.patch.mock.calls[0][0]).toBe("/api/hr/trip-pay/rows/3");
    expect(h.patch.mock.calls[0][1]).toMatchObject({ overnightOverrideSen: 8000, allowanceOverrideSen: null });
  });

  it("an approved month shows no pencil", () => {
    h.data = month({ locked: true });
    open();
    expect(screen.queryByLabelText("Edit Test Helper")).toBeNull();
  });
});

describe("Trip Pay against Delivery Planning (owner 2026-12-25)", () => {
  const change = { field: "state" as const, from: "Selangor", to: "Johor" };
  const DIFFERS: TripRowOut = { ...ROW, id: 4, docNo: "ZZ-DIFFERS", hrEdited: true, rev: "r4", planning: { status: "DIFFERS", differs: [change] } };
  const UPDATED: TripRowOut = { ...ROW, id: 5, docNo: "ZZ-UPDATED", changes: [{ kind: "APPLIED", changes: [change], at: "2026-12-24T16:05:00Z" }] };

  it("opens on the summary; a pill opens only the trips it counts", () => {
    h.data = month({ rows: [ROW, DIFFERS, UPDATED] });
    open();
    expect(screen.queryByText("ZZ-DIFFERS")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Planning differs/ }));
    expect(screen.getAllByText("ZZ-DIFFERS").length).toBeGreaterThan(0);
    expect(screen.queryByText("ZZ-UPDATED")).toBeNull();
    expect(screen.getAllByText("State: HR has Selangor, Delivery Planning has Johor").length).toBeGreaterThan(0);
  });

  it("Trips opens on the rows with a problem, under what is wrong; All trips shows the rest", () => {
    const noState: TripRowOut = { ...ROW, id: 11, docNo: "ZZ-NOSTATE", state: "" };
    const nobody = { driver1: { name: "", employeeId: null }, helper1: { name: "", employeeId: null }, matched: {} };
    const noCrew: TripRowOut = { ...ROW, ...nobody, id: 12, docNo: "ZZ-NOCREW" };
    const ahead: TripRowOut = { ...noCrew, id: 13, docNo: "ZZ-AHEAD", tripDate: "2999-01-01" };
    h.data = month({ rows: [ROW, DIFFERS, UPDATED, noState, noCrew, ahead] });
    open("&view=trips");
    for (const shown of ["ZZ-DIFFERS", "ZZ-UPDATED", "ZZ-NOSTATE", "ZZ-NOCREW"]) expect(screen.getAllByText(shown).length, shown).toBeGreaterThan(0);
    for (const fine of ["ZZ-DISMANTLE", "ZZ-AHEAD"]) expect(screen.queryByText(fine), fine).toBeNull();
    expect(screen.getByText(/^4 of 6 trips need a look/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^All trips/ }));
    expect(screen.getAllByText("ZZ-DISMANTLE").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /^To fix/ }));
    expect(screen.queryByText("ZZ-DISMANTLE")).toBeNull();
  });

  it("a month with nothing to fix says so and points to All trips", () => {
    open("&view=trips");
    expect(screen.getAllByText(/None of the 1 trips has a problem the page can see/).length).toBeGreaterThan(0);
  });

  it("each row names the record it came from, and which side has what", () => {
    const row = (over: Partial<TripRowOut>): TripRowOut => ({ ...ROW, ...over });
    h.data = month({
      rows: [
        row({ ...DIFFERS, origin: "PROJECT", docNo: "ZZ-FAIR" }),
        row({ ...UPDATED, origin: "DO", transferTo: "ZZ-DO-1" }),
        row({ id: 21, origin: "DO", transferTo: "ZZ-DO-2", planning: { status: "GONE", differs: [] } }),
        row({ id: 22, origin: "JOB", refNo: "ZZ-DP-1", state: "" }),
      ],
    });
    open("&view=trips");
    for (const said of [
      "Projects: ZZ-FAIR, Dismantle crew",
      "State: HR has Selangor, Projects has Johor",
      "Delivery Order ZZ-DO-1",
      "Delivery Order changed State: Selangor -> Johor",
      "No longer found: Delivery Order ZZ-DO-2",
      "Delivery Planning ZZ-DP-1",
      "Delivery Planning has no state",
    ]) expect(screen.getAllByText(said).length, said).toBeGreaterThan(0);
  });

  it("Use Planning sends the row as it was seen, and a row that differs cannot be ticked", async () => {
    h.data = month({ rows: [DIFFERS] });
    open("&view=trips&filter=all");
    expect(screen.getAllByLabelText<HTMLInputElement>("Checked ZZ-DIFFERS")[0].disabled).toBe(true);
    fireEvent.click(screen.getAllByText("Use Planning")[0]);
    await waitFor(() => expect(h.post).toHaveBeenCalledWith("/api/hr/trip-pay/rows/4/planning", { use: "planning", rev: "r4" }));
  });

  it("ticking a row saves the check; a checked row leaves the Updated list", async () => {
    h.data = month({ rows: [UPDATED] });
    open("&view=trips&filter=all");
    fireEvent.click(screen.getAllByLabelText("Checked ZZ-UPDATED")[0]);
    await waitFor(() => expect(h.post).toHaveBeenCalledWith("/api/hr/trip-pay/rows/check", { month: "2026-12", checked: true, rows: [{ id: 5, rev: "r1" }] }));
    cleanup();
    h.data = month({ rows: [{ ...UPDATED, checkedAt: "2026-12-25T01:00:00Z" }] });
    open("&view=trips&filter=all");
    expect(screen.queryByRole("button", { name: /^Updated by Planning/ })).toBeNull();
  });

  it("one button checks a lorry-day, leaving out the rows that wait for a choice", async () => {
    h.data = month({ rows: [ROW, DIFFERS, UPDATED] });
    open("&view=trips&filter=all");
    fireEvent.click(screen.getByRole("button", { name: "Check all 2" }));
    await waitFor(() => expect(h.post).toHaveBeenCalledWith("/api/hr/trip-pay/rows/check", { month: "2026-12", checked: true, rows: [{ id: 3, rev: "r1" }, { id: 5, rev: "r1" }] }));
  });

  it("a trip with nobody from HR is left out until Not in HR is opened", () => {
    const outside: TripRowOut = { ...ROW, id: 8, docNo: "ZZ-OUTSIDE", driver1: { name: "ZZ OUTSIDER", employeeId: null }, helper1: { name: "", employeeId: null }, matched: { driver1: null } };
    const mixed: TripRowOut = { ...ROW, id: 9, docNo: "ZZ-MIXED", driver1: { name: "ZZ STRANGER", employeeId: null }, matched: { driver1: null, helper1: 7 } };
    const noCrew: TripRowOut = { ...ROW, id: 10, docNo: "ZZ-NOCREW", driver1: { name: "", employeeId: null }, helper1: { name: "", employeeId: null }, matched: {} };
    h.data = month({ rows: [ROW, outside, mixed, noCrew] });
    open("&view=trips&filter=all");
    expect(screen.queryByText("ZZ-OUTSIDE")).toBeNull();
    for (const shown of ["ZZ-DISMANTLE", "ZZ-MIXED", "ZZ-NOCREW"]) expect(screen.getAllByText(shown).length, shown).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /^Not checked/ }).textContent).toContain("3");
    fireEvent.click(screen.getByRole("button", { name: /^Unknown name/ }));
    expect(screen.getByText("ZZ STRANGER (1)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Not in HR/ }));
    expect(screen.getAllByText("ZZ-OUTSIDE").length).toBeGreaterThan(0);
    expect(screen.queryByText("ZZ-MIXED")).toBeNull();
    expect(screen.getByText("ZZ OUTSIDER (1)")).toBeTruthy();
  });

  it("trips sit under a heading per lorry and day", () => {
    h.data = month({ rows: [ROW, { ...DIFFERS, tripDate: "2026-11-24", checkedAt: "2026-12-25T01:00:00Z" }] });
    open("&view=trips&filter=all");
    expect(screen.getByText(/ZZ1 · DRIVER, HELPER · 1 to check/)).toBeTruthy();
    expect(screen.getByText(/ZZ1 · DRIVER, HELPER · Checked/)).toBeTruthy();
  });

  it("no text in a trip row stays on one line when the table wraps (owner 2026-12-26)", () => {
    const GONE: TripRowOut = { ...ROW, id: 6, docNo: "ZZ-GONE", planning: { status: "GONE", differs: [] } };
    const none = { name: "", employeeId: null };
    const NOCREW: TripRowOut = { ...ROW, id: 7, docNo: "ZZ-EMPTY", driver1: none, helper1: none, matched: {} };
    h.data = month({ rows: [DIFFERS, UPDATED, GONE, NOCREW] });
    const { container } = open("&view=trips&filter=all");
    const oneLine = [...container.querySelectorAll("td[data-col-key] .whitespace-nowrap, td[data-col-key] .truncate")].filter((el) => !/^(Use Planning|Keep mine)$/.test(el.textContent));
    expect(oneLine.length).toBeGreaterThanOrEqual(4);
    for (const el of oneLine) expect(el.className, el.textContent).toContain("group-data-[wrap]/cell:whitespace-normal");
  });
});
