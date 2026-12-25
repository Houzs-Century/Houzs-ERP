import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TRIP_RATES } from "../../vendor/shared/hr-trip-pay";
import type { TripPayResponse, TripPersonPay, TripRowOut } from "./hrApi";

const h = vi.hoisted(() => ({ put: vi.fn(), patch: vi.fn(), data: null as unknown }));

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
  canManage: true,
  ...over,
});

vi.mock("../../api/client", () => ({ api: { get: vi.fn(), post: vi.fn(), del: vi.fn(), put: h.put, patch: h.patch } }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock("./HrPageHeader", () => ({ HrPageHeader: () => null }));
vi.mock("./hrApi", async (orig) => ({ ...(await orig<object>()), useTripPay: () => ({ data: h.data, loading: false, error: null, reload: vi.fn() }) }));

import { TripPayTab } from "./TripPayTab";

const open = () =>
  render(
    <MemoryRouter initialEntries={["/hr?month=2026-12"]}>
      <TripPayTab />
    </MemoryRouter>,
  );

beforeEach(() => {
  h.data = month();
  h.put.mockResolvedValue({ ok: true });
  h.patch.mockResolvedValue({ ok: true });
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
    open();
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
