import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { LorryCapacity } from "./LorryCapacity";
import type { LorryRow } from "./LogisticDailySection";

const lorry = (plate: string, is_internal: boolean) => ({
  lorry_id: plate, plate, type: "LORRY_17FT", is_internal, work_days: 0, repair_days: 0, available_days: 20, utilisation: null,
  total_trips: 0, delivery_days: 0, deliveries: 0, orders_per_trip: null, setup_dismantle: 0, pickups: 0, services: 0,
  delivery_revenue_sen: 0, revenue_per_order_sen: null, revenue_per_trip_sen: null, running_cost_sen: null,
});
const asked: string[] = [];

vi.mock("../../vendor/scm/lib/lorry-capacity-queries", () => ({
  useLorryCapacity: ({ fleet }: { fleet: string }) => {
    asked.push(fleet);
    return { data: { lorries: [lorry("VAB 1234", true), lorry("VAB 5678", true)], km_incomplete: null }, isLoading: false, error: null };
  },
  useToggleLorryInHouse: () => ({ mutate: () => {} }),
  useSetRepairDays: () => ({ mutate: () => {} }),
}));
vi.mock("../../vendor/scm/lib/lorry-routes-queries", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRoadFigures: () => ({ data: [] }),
  useRoadDaily: () => ({ data: { days: [], onSite: [] }, isLoading: false, error: null }),
}));
vi.mock("../../vendor/scm/lib/on-time-queries", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useOnTime: () => ({ data: { byLorry: [] } }),
}));
vi.mock("../../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => () => {} }));

afterEach(cleanup);

const busy: LorryRow = {
  lorry: "VAB 1234", internal: true, daysOut: 18, fairTrips: 1, stockTrips: 0, usedDays: 18, trips: 19, otherTrips: 1, doOrders: 72,
  serviceOrders: 0, workingDays: 20, downDays: 0, occupancyPct: 95, orders: 72, amountSen: 9_000_000, perDayOutSen: 500_000,
};

it("says how full our own lorries were, and explains the counting only when asked", () => {
  render(
    <MemoryRouter>
      <LorryCapacity period={{ from: "2026-12-01", to: "2026-12-25" }} overviewLorries={[busy]} />
    </MemoryRouter>,
  );
  expect(asked[0]).toBe("internal");
  expect(screen.getByText("48%")).toBeTruthy();
  expect(screen.getByText("19 trips in 40 days")).toBeTruthy();
  expect(screen.getByText("RM 1,250.00 an order")).toBeTruthy();
  expect(screen.queryByText(/half a trip/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "How this is counted: How full the lorries were" }));
  expect(screen.getByText(/half a trip/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Outsourced" }));
  expect(asked.at(-1)).toBe("outsourced");
});
