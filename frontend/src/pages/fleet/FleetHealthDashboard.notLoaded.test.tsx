import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock("../../api/client", () => ({ api: { get: apiGet, post: vi.fn(), patch: vi.fn(), del: vi.fn() } }));
vi.mock("../../vendor/scm/lib/lorries-queries", () => ({ useEngineOffIds: () => new Set<string>() }));
vi.mock("../scm-v2/LorryLiveMap", () => ({ LorryLiveMap: () => <div>ZZTEST map</div> }));

import { FleetHealth } from "./FleetHealthDashboard";

const FAILED = "Couldn't load the fleet.";
const ALL_FINE = [/Every lorry can go out/, /None expired/, /0 breakdowns/, /No repairs logged/, /No lorry is down/, /0 of 0/, /0 lorries/];
const LORRY = {
  id: "l-1", plate: "ZZT 1", region: "KL", driverName: "ZZTEST Driver", vehicleType: "LORRY", model: null, mileageKm: 1000, mileageDate: null,
  mileageSource: "reading", mileageFlagged: false, nextServiceKm: null, nextServiceDate: null, outOfService: false, outOfServiceReason: null, notes: null,
  status: "AVAILABLE", statusLabel: "Available", canDispatch: true, compliance: {}, planCount: 0, plansOverdue: 0, plansDueSoon: 0, nextPlan: null,
  lengthFt: 17, widthFt: 7, heightFt: 7,
};
const FLEET = {
  today: "2027-01-02",
  kpis: {
    expiredDocs: 0, expiring30: 0, expiring60: 0, expiring90: 0, serviceDue: 0, serviceOverdue: 0, activeBreakdowns: 0, complianceBlocked: 0,
    cantDispatch: 0, openWorkOrders: 0, fleetSize: 1, repairSpendThisMonthSen: null, costliestVehicle: null, costliestVehicleSen: null,
  },
  statusCounts: { AVAILABLE: 1 },
  vehicles: [LORRY],
};
const refused = () => Promise.reject(new Error("ZZTEST could not load"));
let fleet: () => Promise<unknown>;

beforeEach(() => {
  fleet = () => Promise.resolve(FLEET);
  apiGet.mockReset();
  apiGet.mockImplementation((url: string) => (url === "/api/fleet-maintenance/dashboard" ? fleet() : Promise.resolve({})));
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const open = (url = "/fleet-health") =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}><FleetHealth /></MemoryRouter>
    </QueryClientProvider>,
  );
const saysAllFine = () => ALL_FINE.filter((words) => screen.queryAllByText(words).length > 0).map(String);

describe("Fleet Health when the lorries did not load", () => {
  it("says only that, and not that every lorry can go out", async () => {
    fleet = refused;
    open();
    const alert = await screen.findByRole("alert");
    expect(saysAllFine()).toEqual([]);
    expect(alert.textContent).toContain(FAILED);
    expect(screen.queryByText("Warehouse")).toBeNull();
  });

  it("Try again reads them again and shows the fleet", async () => {
    fleet = refused;
    open();
    const again = await screen.findByRole("button", { name: "Try again" });
    fleet = () => Promise.resolve(FLEET);
    fireEvent.click(again);
    expect(await screen.findByText("Every lorry can go out")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "ZZT 1" }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the same when there is no connection", async () => {
    onlineManager.setOnline(false);
    open();
    expect((await screen.findByRole("alert")).textContent).toContain(FAILED);
    expect(saysAllFine()).toEqual([]);
  });

  it("says it is loading, and nothing about the lorries yet", () => {
    fleet = () => new Promise(() => {});
    open();
    expect(screen.getAllByText("Loading…").length).toBeGreaterThanOrEqual(4);
    expect(saysAllFine()).toEqual([]);
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it("keeps the live map, which does not need this list", async () => {
    fleet = refused;
    open("/fleet-health?view=map");
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    expect(screen.getByText("ZZTEST map")).toBeTruthy();
    expect(screen.queryByText(FAILED)).toBeNull();
  });
});
