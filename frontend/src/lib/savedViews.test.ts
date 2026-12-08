import { describe, expect, it } from "vitest";
import { checkView, diffView, layoutVisibleKeys, nextViewName, reopenRememberedView, type BoardShape, type ViewOption, type ViewState } from "./savedViews";
import { EMPTY_LAYOUT, type SavedViewFilters, type StoredLayout } from "./tableLayouts";

const layout = (over: Partial<StoredLayout> = {}): StoredLayout => ({
  ...EMPTY_LAYOUT,
  order: ["so_no", "customer", "branding"],
  ...over,
});

const filters = (over: Partial<SavedViewFilters> = {}): SavedViewFilters => ({
  page: { region: "KL" },
  sort: null,
  funnels: {},
  search: "",
  ...over,
});

const shape: BoardShape = {
  columns: new Map([
    ["so_no", "SO No."],
    ["customer", "Customer Name"],
    ["branding", "Branding"],
  ]),
  movable: [
    { key: "so_no", defaultHidden: false },
    { key: "customer", defaultHidden: false },
    { key: "branding", defaultHidden: false },
  ],
  pageLabels: { region: "Region", state: "State" },
  pageValues: {
    region: new Map([
      ["KL", "KL/SEL"],
      ["NORTHERN", "Northern"],
    ]),
    state: new Map([["OVERDUE", "Overdue"]]),
  },
};

const view = (over: Partial<ViewOption> = {}): ViewOption => ({
  ref: "saved:1",
  name: "KL this week",
  layout: layout(),
  filters: filters(),
  ownId: 1,
  tableKey: "board",
  canUpdate: true,
  sharedName: null,
  builtIn: false,
  ...over,
});

const state = (over: Partial<ViewState> = {}): ViewState => {
  const base = { layout: layout(), filters: filters(), ...over };
  return { shown: layoutVisibleKeys(base.layout, shape.movable), ...base };
};

describe("diffView", () => {
  it("reports nothing when the screen matches the view", () => {
    expect(diffView(view(), state(), shape)).toEqual([]);
  });

  it("names a changed page filter by its labels", () => {
    const changes = diffView(view(), state({ filters: filters({ page: { region: "NORTHERN" } }) }), shape);
    expect(changes).toEqual([{ label: "Region", from: "KL/SEL", to: "Northern" }]);
  });

  it("treats a cleared page filter as All", () => {
    const changes = diffView(view(), state({ filters: filters({ page: {} }) }), shape);
    expect(changes).toEqual([{ label: "Region", from: "KL/SEL", to: "All" }]);
  });

  it("reports search, sort, column filter and column changes", () => {
    const changes = diffView(
      view(),
      state({
        layout: layout({ hidden: ["branding"] }),
        filters: filters({ search: "wong", sort: { key: "customer", dir: "asc" }, funnels: { branding: ["ZANOTTI"] } }),
      }),
      shape,
    );
    expect(changes.map((c) => c.label)).toEqual(["Search", "Sort", "Branding filter", "Columns"]);
  });

  it("ignores width changes and column filter order", () => {
    const saved = view({ filters: filters({ funnels: { branding: ["A", "B"] } }) });
    const now = state({
      layout: layout({ widths: { so_no: 300 } }),
      filters: filters({ funnels: { branding: ["B", "A"] } }),
    });
    expect(diffView(saved, now, shape)).toEqual([]);
  });

  it("compares only columns for a layout saved before views existed", () => {
    const old = view({ filters: null });
    expect(diffView(old, state({ filters: filters({ page: { region: "NORTHERN" }, search: "x" }) }), shape)).toEqual([]);
    expect(diffView(old, state({ layout: layout({ hidden: ["customer"] }) }), shape)).toHaveLength(1);
  });
});

describe("checkView", () => {
  it("passes a view the board can still show", () => {
    expect(checkView(view(), shape).problems).toEqual([]);
  });

  it("flags a shown column the board no longer has and keeps the rest", () => {
    const result = checkView(view({ layout: layout({ order: ["so_no", "lorry_plate", "customer"] }) }), shape);
    expect(result.problems).toEqual([
      { kind: "column", key: "lorry_plate", text: 'Column "lorry_plate" is no longer on this board' },
    ]);
    expect(result.repaired.layout.order).toEqual(["so_no", "customer"]);
  });

  it("does not flag a missing column that was hidden anyway", () => {
    const result = checkView(view({ layout: layout({ order: ["so_no", "gone"], hidden: ["gone"] }) }), shape);
    expect(result.problems).toEqual([]);
  });

  it("flags a page filter value that is gone, and the repair turns it into All", () => {
    const result = checkView(view({ filters: filters({ page: { region: "SABAH", state: "OVERDUE" } }) }), shape);
    expect(result.problems.map((p) => [p.kind, p.key])).toEqual([["filter", "region"]]);
    expect(result.repaired.filters.page).toEqual({ state: "OVERDUE" });
    expect(result.kept).toContain("State: Overdue");
  });

  it("flags a sort or column filter on a column that is gone", () => {
    const result = checkView(
      view({ filters: filters({ sort: { key: "gone", dir: "asc" }, funnels: { gone: ["x"], branding: ["Z"] } }) }),
      shape,
    );
    expect(result.problems.map((p) => p.kind)).toEqual(["sort", "filter"]);
    expect(result.repaired.filters.sort).toBeNull();
    expect(result.repaired.filters.funnels).toEqual({ branding: ["Z"] });
  });

  it("does not judge a page filter whose options are still loading", () => {
    const loading: BoardShape = { ...shape, pageValues: { state: shape.pageValues.state! } };
    expect(checkView(view({ filters: filters({ page: { region: "ANYTHING" } }) }), loading).problems).toEqual([]);
  });
});

describe("nextViewName", () => {
  it("keeps a free name and numbers a taken one, case-insensitively", () => {
    expect(nextViewName("Overdue", [])).toBe("Overdue");
    expect(nextViewName("Overdue", ["overdue", "Overdue 2"])).toBe("Overdue 3");
  });
});

describe("reopenRememberedView", () => {
  it("reopens when the page was not opened from a link", () => {
    expect(reopenRememberedView({ filters: filters() }, null)).toBe(true);
  });

  it("reopens when the link carries the view's own filters", () => {
    expect(reopenRememberedView({ filters: filters() }, { region: "KL" })).toBe(true);
  });

  it("keeps the link when its filters differ from the view's", () => {
    expect(reopenRememberedView({ filters: filters() }, { region: "NORTHERN" })).toBe(false);
    expect(reopenRememberedView({ filters: filters() }, { region: "KL", state: "OVERDUE" })).toBe(false);
  });

  it("reopens a columns-only layout, which keeps the link's filters anyway", () => {
    expect(reopenRememberedView({ filters: null }, { region: "NORTHERN" })).toBe(true);
  });
});
