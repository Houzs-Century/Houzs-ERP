import { describe, expect, test, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DeliveryPlanningBoard, type DeliveryPlanningBoardProps } from "./DeliveryPlanningBoard";
import type { PlanningOrder } from "../lib/delivery-planning-queries";
import { mergeColumnOrder } from "../../../lib/mergeColumnOrder";
import type { GridColumn } from "../../../components/DataGridCompat";

let grid: GridColumn<PlanningOrder>[] = [];
vi.mock("../../../hooks/peopleReads", () => ({ useMayReadScmArea: () => true }));
vi.mock("../../../components/DataGridCompat", () => ({
  DataGridCompat: ({ rows, columns }: { rows: PlanningOrder[]; columns: GridColumn<PlanningOrder>[] }) => {
    grid = columns;
    return (
      <table><tbody>{rows.map((r) => (
        <tr key={r.so_doc_no} data-testid={`row-${r.so_doc_no}`}>
          {columns.filter((c) => c.key === "so_note").map((c) => <td key={c.key} data-col={c.key}>{c.accessor(r)}</td>)}
        </tr>
      ))}</tbody></table>
    );
  },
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

const LONG = "Call the guard house first, then use the service lift at block B because the main lift is too small";
const base = { region: "KL", delivery_state: "PENDING_SCHEDULE", arrangement_stage: "PENDING_DATE" } as const;
const NOTED = order({ ...base, row_type: "so", so_doc_no: "SO-1", so_note: LONG, dp_remark: "Logistics text" });
const BLANK = order({ ...base, row_type: "so", so_doc_no: "SO-2", so_note: null });
const JOBS = (["assr", "dp", "project"] as const).map((row_type) => order({ ...base, row_type, so_doc_no: `JOB-${row_type}`, so_note: null }));

function Harness({ initialState, orders }: { initialState: string; orders: PlanningOrder[] }) {
  const [activeState, setActiveState] = useState(initialState);
  const [selectedKeys] = useState<Set<string>>(new Set());
  const props: DeliveryPlanningBoardProps = {
    orders,
    counts: { ALL: orders.length, OVERDUE: 1, PENDING_DELIVERY: 0, PENDING_SCHEDULE: 1, DELIVERED: 0 },
    regionTabs: [{ key: "ALL", label: "All" }] as unknown as DeliveryPlanningBoardProps["regionTabs"],
    activeRegion: "ALL",
    onRegionChange: () => {},
    stateTabs: { activeState, postage: { count: null }, onStateChange: setActiveState },
    dateSuggestions: null,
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

const cell = (doc: string, col: string) => screen.getByTestId(`row-${doc}`).querySelector(`[data-col="${col}"]`) as HTMLElement;

describe("SO Note column (owner 2026-12-22)", () => {
  test("shows the note with its full text on hover, a dash when blank, n/a on non-SO rows, and no input", () => {
    render(<Harness initialState="PENDING_SCHEDULE" orders={[NOTED, BLANK, ...JOBS]} />);
    expect(cell("SO-1", "so_note").textContent).toBe(LONG);
    expect(cell("SO-1", "so_note").querySelector("[title]")?.getAttribute("title")).toBe(LONG);
    expect(cell("SO-1", "so_note").querySelector("input, textarea, select")).toBeNull();
    expect(cell("SO-2", "so_note").textContent).toBe("—");
    for (const j of JOBS) expect(cell(j.so_doc_no, "so_note").textContent).toBe("n/a");
  });

  test("sits right after Remarks, shown by default, searchable and exportable; Remark 4 stays, hidden", () => {
    render(<Harness initialState="PENDING_SCHEDULE" orders={[NOTED]} />);
    const keys = grid.map((c) => c.key);
    expect(keys.indexOf("so_note")).toBe(keys.indexOf("dp_remark") + 1);
    const col = grid.find((c) => c.key === "so_note")!;
    expect(col.defaultHidden).toBeFalsy();
    expect(col.searchValue?.(NOTED)).toBe(LONG);
    expect(col.exportValue?.(NOTED)).toBe(LONG);
    expect(grid.find((c) => c.key === "delivery_substatus")).toMatchObject({ label: "Remark 4", defaultHidden: true });
  });

  test("a layout saved before the column existed keeps its order and gains it beside Remarks", () => {
    expect(mergeColumnOrder(["debtor_name", "dp_remark", "so_doc_no"], ["so_doc_no", "debtor_name", "dp_remark", "so_note"]))
      .toEqual(["debtor_name", "dp_remark", "so_note", "so_doc_no"]);
  });
});
