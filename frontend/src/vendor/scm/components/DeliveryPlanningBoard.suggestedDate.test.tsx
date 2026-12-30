import { describe, expect, test, vi } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { fmtDate } from "@2990s/shared";
import { DeliveryPlanningBoard, type DeliveryPlanningBoardProps } from "./DeliveryPlanningBoard";
import type { PlanningOrder } from "../lib/delivery-planning-queries";
import { suggestDeliveryDates } from "../lib/suggest-delivery-date";
import type { DayRoomResponse } from "../lib/delivery-day-room";
import type { GridColumn } from "../../../components/DataGridCompat";

vi.mock("../../../hooks/peopleReads", () => ({ useMayReadScmArea: () => true }));
vi.mock("../../../components/DataGridCompat", () => ({
  DataGridCompat: ({ rows, columns }: { rows: PlanningOrder[]; columns: GridColumn<PlanningOrder>[] }) => (
    <table><tbody>{rows.map((r) => (
      <tr key={r.so_doc_no} data-testid={`row-${r.so_doc_no}`}>
        {columns.filter((c) => c.key === "suggested_delivery_date" || c.key === "suggested_reason").map((c) => <td key={c.key} data-col={c.key}>{c.accessor(r)}</td>)}
      </tr>
    ))}</tbody></table>
  ),
}));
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
const tomorrow = new Date(Date.now() + 8 * 3600_000 + 86_400_000).toISOString().slice(0, 10);

const PENDING = order({ row_type: "so", so_doc_no: "SO-1", region: "KL", delivery_state: "PENDING_SCHEDULE", delivery_message_status: null,
  amended_delivery_date: null, is_main_ready: true, sales_exemption_expiry: "2026-01-05", arrangement_stage: "PENDING_DATE", warehouse_id: "wh" });
const NO_STOCK = order({ ...PENDING, so_doc_no: "SO-2", is_main_ready: false });
const MESSAGED = order({ ...PENDING, so_doc_no: "SO-3", delivery_message_status: "Pending customer reply" });

const schedule = vi.fn();

function Harness({ initialState, orders, dateSuggestions = null }: { initialState: string; orders: PlanningOrder[]; dateSuggestions?: DeliveryPlanningBoardProps["dateSuggestions"] }) {
  const [activeState, setActiveState] = useState(initialState);
  const [selectedKeys] = useState<Set<string>>(new Set());
  const props: DeliveryPlanningBoardProps = {
    orders,
    dateSuggestions,
    counts: { ALL: orders.length, OVERDUE: 1, PENDING_DELIVERY: 0, PENDING_SCHEDULE: 1, DELIVERED: 0 },
    regionTabs: [{ key: "ALL", label: "All" }] as unknown as DeliveryPlanningBoardProps["regionTabs"],
    activeRegion: "ALL",
    onRegionChange: () => {},
    stateTabs: { activeState, postage: { count: null }, onStateChange: setActiveState },
    selectedKeys,
    onToggle: () => {},
    onToggleAll: () => {},
    onClearSelection: () => {},
    onRowsSaved: null,
    sched: { isPending: false, mutate: schedule } as unknown as DeliveryPlanningBoardProps["sched"],
    drivers: [],
    lorries: [],
  };
  return (
    <MemoryRouter>
      <DeliveryPlanningBoard {...props} />
    </MemoryRouter>
  );
}

const cell = (doc: string, col: string) => screen.getByTestId(`row-${doc}`).querySelector(`[data-col="${col}"]`) as HTMLElement;

describe("Suggested Delivery Date + Reason columns (DP item 6, owner 2026-12-11)", () => {
  test("a pending SO row shows tomorrow and a reason that opens the explanation", () => {
    render(<Harness initialState="PENDING_SCHEDULE" orders={[PENDING, NO_STOCK, MESSAGED]} />);
    expect(cell("SO-1", "suggested_delivery_date").textContent).toBe(fmtDate(tomorrow));
    fireEvent.click(within(cell("SO-1", "suggested_reason")).getByRole("button", { name: /Expiry passed \d+d ago: earliest day/ }));
    const dialog = screen.getByRole("dialog", { name: "Why this date for SO-1" });
    expect(within(dialog).getByText(/A hint only: nothing is saved/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("stock not ready gives no date; a row with a message status gets no hint", () => {
    render(<Harness initialState="PENDING_SCHEDULE" orders={[PENDING, NO_STOCK, MESSAGED]} />);
    expect(cell("SO-2", "suggested_delivery_date").textContent).toBe("—");
    expect(within(cell("SO-2", "suggested_reason")).getByRole("button").textContent).toBe("Stock not ready");
    expect(cell("SO-3", "suggested_reason").textContent).toBe("");
  });

  test("the dialog shows the room and the refused day; Accept saves the date and nothing else", () => {
    schedule.mockClear();
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const later = new Date(Date.parse(tomorrow) + 86_400_000).toISOString().slice(0, 10);
    const facts: DayRoomResponse = { from: tomorrow, to: "2099-01-01", sets: { "SO-1": 2 }, drivers: 1, leave: [], locks: [{ warehouseIds: ["wh"], date: tomorrow }],
      lorries: [{ plate: "TST 1", warehouseIds: [], maxSets: 10, maxRevenueSen: null, off: [] }] };
    render(<Harness initialState="PENDING_SCHEDULE" orders={[PENDING]} dateSuggestions={{ byRow: suggestDeliveryDates([PENDING], today, facts), waitingFor: null }} />);
    fireEvent.click(within(cell("SO-1", "suggested_reason")).getByRole("button"));
    const dialog = screen.getByRole("dialog");
    expect(cell("SO-1", "suggested_reason").contains(dialog)).toBe(false);
    expect(within(dialog).getByText("0 of 10 sets booked before this order; 1 of 1 lorries can go out")).toBeTruthy();
    expect(within(dialog).getByText(`${fmtDate(tomorrow)} is locked`)).toBeTruthy();
    expect(schedule).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: `Accept ${fmtDate(later)}` }));
    expect(schedule.mock.calls).toEqual([[{ type: "so", id: "SO-1", scheduleDate: later, onlyIfUndated: true }]]);
  });

  test("while the room is being read the row says so and shows no date", () => {
    render(<Harness initialState="PENDING_SCHEDULE" orders={[PENDING, MESSAGED]} dateSuggestions={{ byRow: new Map(), waitingFor: "room" }} />);
    expect(cell("SO-1", "suggested_reason").textContent).toBe("Checking lorry room...");
    expect(cell("SO-1", "suggested_delivery_date").textContent).toBe("—");
    expect(cell("SO-3", "suggested_reason").textContent).toBe("");
  });

  test("when part of the board could not load the row says so", () => {
    render(<Harness initialState="PENDING_SCHEDULE" orders={[PENDING]} dateSuggestions={{ byRow: new Map(), waitingFor: "orders" }} />);
    expect(cell("SO-1", "suggested_reason").textContent).toBe("Some orders did not load. Retry above the table.");
  });

  test("without a room check there is no Accept button", () => {
    render(<Harness initialState="PENDING_SCHEDULE" orders={[PENDING]} />);
    fireEvent.click(within(cell("SO-1", "suggested_reason")).getByRole("button"));
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /^Accept/ })).toBeNull();
  });
});
