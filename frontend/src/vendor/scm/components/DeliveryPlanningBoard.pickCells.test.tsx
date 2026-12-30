import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DeliveryPlanningBoard, type DeliveryPlanningBoardProps } from "./DeliveryPlanningBoard";
import type { PlanningOrder } from "../lib/delivery-planning-queries";
import type { GridColumn } from "../../../components/DataGridCompat";

const { update } = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("../../../hooks/peopleReads", () => ({ useMayReadScmArea: () => true }));
vi.mock("../../../components/DataGridCompat", () => ({
  DataGridCompat: ({ rows, columns }: { rows: PlanningOrder[]; columns: GridColumn<PlanningOrder>[] }) => (
    <table><tbody>{rows.map((r) => (
      <tr key={r.so_doc_no} data-testid={`row-${r.so_doc_no}`}>
        {columns.filter((c) => c.key === "delivery_message_status" || c.key === "amend_reason").map((c) => <td key={c.key} data-col={c.key}>{c.accessor(r)}</td>)}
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
vi.mock("../lib/delivery-amend-reasons-queries", () => ({ useAmendReasonOptions: () => ["Customer asked", "Stock late"] }));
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
  useUpdateDeliveryFields: () => ({ mutate: update, mutateAsync: async () => {}, isPending: false }),
  useAssignDoCrew: () => ({ mutate: () => {}, mutateAsync: async () => {}, isPending: false }),
  useDpCrew: () => ({ mutate: () => {}, mutateAsync: async () => {}, isPending: false }),
}));

const order = (o: Partial<PlanningOrder>): PlanningOrder => o as unknown as PlanningOrder;
const ROW = order({ row_type: "so", so_doc_no: "SO-1", region: "KL", delivery_state: "PENDING_DELIVERY", warehouse_id: "wh",
  amended_delivery_date: "2026-01-05", customer_delivery_date: "2026-01-05",
  delivery_message_status: "Done Send", amend_reason: "Stock late" });

const props = {
  orders: [ROW],
  counts: { ALL: 1, OVERDUE: 0, PENDING_DELIVERY: 1, PENDING_SCHEDULE: 0, DELIVERED: 0 },
  regionTabs: [{ key: "ALL", label: "All" }],
  activeRegion: "ALL",
  onRegionChange: () => {},
  stateTabs: { activeState: "ALL", onStateChange: () => {} },
  selectedKeys: new Set<string>(),
  onToggle: () => {},
  onToggleAll: () => {},
  onClearSelection: () => {},
  onRowsSaved: null,
  sched: { isPending: false, mutate: () => {} },
  drivers: [],
  lorries: [],
  dateSuggestions: null,
} as unknown as DeliveryPlanningBoardProps;

const pick = (title: string) => screen.getByTitle<HTMLSelectElement>(title);
const words = (el: HTMLSelectElement) => [...el.options].map((o) => o.text);

beforeEach(() => {
  update.mockClear();
  render(<MemoryRouter><DeliveryPlanningBoard {...props} /></MemoryRouter>);
});

describe.each([
  { title: "Customer-message workflow status", value: "Done Send", other: "Invalid Data", field: "deliveryMessageStatus" },
  { title: "Amend / reschedule reason", value: "Stock late", other: "Customer asked", field: "amendReason" },
])("$title", ({ title, value, other, field }) => {
  test("a closed cell holds only its own value", () => {
    expect(words(pick(title))).toEqual(["—", value]);
    expect(pick(title).value).toBe(value);
  });

  test.each([["pressing", fireEvent.pointerDown], ["tabbing to", fireEvent.focus]])("%s it lists every choice and keeps the value", (_how, open) => {
    open(pick(title));
    expect(words(pick(title))).toContain(other);
    expect(words(pick(title)).filter((w) => w === value)).toHaveLength(1);
    expect(pick(title).value).toBe(value);
  });

  test("a choice is saved", () => {
    fireEvent.focus(pick(title));
    fireEvent.change(pick(title), { target: { value: other } });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: "SO-1", [field]: other }), expect.anything());
  });
});
