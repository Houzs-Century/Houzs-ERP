/* G3 (owner 2026-12-08): the "needs a date" count (Pending Date Arrangement)
   shows on EVERY state tab, not only Pending Schedule, so a Service Case waiting
   for a delivery date is never out of sight; clicking it jumps to Pending
   Schedule. The real board is mounted; its heavy grid and data/mutation hooks are
   stubbed so only the tab rail and the badge (the new markup) are exercised. */
import { describe, expect, test } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { vi } from "vitest";
import { DeliveryPlanningBoard, type DeliveryPlanningBoardProps } from "./DeliveryPlanningBoard";
import type { PlanningOrder } from "../lib/delivery-planning-queries";

// The grid lives below the badge and drags in 40 column renderers; it is not what
// this test is about, so replace it with an inert stub.
vi.mock("../../../components/DataGridCompat", () => ({
  DataGridCompat: () => <div data-testid="grid" />,
}));

// Inert shapes for the board's internal data/mutation hooks so it mounts with no
// network. Factories inline their own stub (vi.mock is hoisted above top-level consts).
vi.mock("./ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("./NotifyDialog", () => ({ useNotify: () => async () => {} }));
vi.mock("../../../hooks/useStaffLookup", () => ({ useStaffLookup: () => ({ nameOf: () => null }) }));
vi.mock("../lib/trips-queries", () => ({
  useUpdateTrip: () => ({ mutate: () => {}, mutateAsync: async () => {}, isPending: false }),
}));
vi.mock("../lib/helpers-queries", () => ({ useHelpers: () => ({ data: [] }) }));
vi.mock("../lib/delivery-amend-reasons-queries", () => ({ useAmendReasonOptions: () => [] }));
vi.mock("../lib/delivery-row-mark", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/delivery-row-mark")>()),
  useDeliveryRowMarks: () => ({ data: undefined }),
  useBulkSetRowMark: () => ({ mutate: () => {}, mutateAsync: async () => {}, isPending: false }),
  useBulkClearRowMark: () => ({ mutate: () => {}, mutateAsync: async () => {}, isPending: false }),
}));
vi.mock("../lib/localities-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/localities-queries")>()),
  useLocalities: () => ({ data: [] }),
}));
vi.mock("../lib/delivery-planning-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/delivery-planning-queries")>()),
  useUpdateDeliveryFields: () => ({ mutate: () => {}, mutateAsync: async () => {}, isPending: false }),
  useAssignDoCrew: () => ({ mutate: () => {}, mutateAsync: async () => {}, isPending: false }),
  useDpCrew: () => ({ mutate: () => {}, mutateAsync: async () => {}, isPending: false }),
}));

const order = (o: Partial<PlanningOrder>): PlanningOrder => o as unknown as PlanningOrder;

// A leg that still needs a date (PENDING_SCHEDULE + arrangement_stage PENDING_DATE)
// is what the badge counts; an OVERDUE leg gives the Overdue tab something to be on.
const NEEDS_DATE = order({ row_type: "assr", delivery_state: "PENDING_SCHEDULE", arrangement_stage: "PENDING_DATE" });
const OVERDUE = order({ row_type: "assr", delivery_state: "OVERDUE", arrangement_stage: null });

function Harness({ initialState, orders }: { initialState: string; orders: PlanningOrder[] }) {
  const [activeState, setActiveState] = useState(initialState);
  const [selectedKeys] = useState<Set<string>>(new Set());
  const props: DeliveryPlanningBoardProps = {
    orders,
    counts: { ALL: orders.length, OVERDUE: 1, PENDING_DELIVERY: 0, PENDING_SCHEDULE: 1, DELIVERED: 0 },
    regionTabs: [{ key: "ALL", label: "All" }] as unknown as DeliveryPlanningBoardProps["regionTabs"],
    activeRegion: "ALL",
    onRegionChange: () => {},
    stateTabs: { activeState, onStateChange: setActiveState },
    selectedKeys,
    onToggle: () => {},
    onToggleAll: () => {},
    onClearSelection: () => {},
    onRowsSaved: null,
    sched: { isPending: false } as unknown as DeliveryPlanningBoardProps["sched"],
    drivers: [],
    lorries: [],
  };
  return (
    <MemoryRouter>
      <DeliveryPlanningBoard {...props} />
    </MemoryRouter>
  );
}

const badge = () => screen.queryByRole("button", { name: /Pending Date Arrangement 1/ });

describe("Pending-date badge on every tab (G3, owner 2026-12-08)", () => {
  test("shows as a clickable count while on a non-schedule tab (Overdue)", () => {
    render(<Harness initialState="OVERDUE" orders={[OVERDUE, NEEDS_DATE]} />);
    expect(badge()).not.toBeNull();
  });

  test("clicking it jumps to Pending Schedule, where it is no longer the jump button", () => {
    render(<Harness initialState="OVERDUE" orders={[OVERDUE, NEEDS_DATE]} />);
    fireEvent.click(badge()!);
    // On Pending Schedule the same count shows as a plain sub-line (a div), not a button.
    expect(badge()).toBeNull();
    expect(screen.getByText(/Date arranged/)).toBeTruthy();
  });

  test("is absent when nothing is waiting for a date", () => {
    render(<Harness initialState="OVERDUE" orders={[OVERDUE]} />);
    expect(screen.queryByRole("button", { name: /Pending Date Arrangement/ })).toBeNull();
  });
});
