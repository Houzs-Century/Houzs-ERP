import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { DataTable, type Column } from "./DataTable";
import { ViewsBar, __resetViewsBarForTest, type ViewsPageFilters } from "./ViewsBar";
import { __resetViewHandlesForTest, publishViewHandle } from "./viewHandleStore";
import { __resetTableLayoutsForTest, hydrateTableLayouts, type StoredLayout } from "../lib/tableLayouts";
import { api } from "../api/client";

vi.mock("../api/client", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() },
}));
const mockApi = api as unknown as Record<"get" | "post" | "patch" | "put" | "del", ReturnType<typeof vi.fn>>;

type Row = { id: number; name: string };
const columns: Column<Row>[] = [
  { key: "a", label: "Alpha", render: (r) => r.name },
  { key: "b", label: "Bravo", render: (r) => r.name },
  { key: "d", label: "Delta", render: (r) => r.name },
];
const rows: Row[] = [{ id: 1, name: "One" }];
const L = (over: Partial<StoredLayout>): StoredLayout => ({
  order: [], hidden: [], shown: [], widths: {}, pinned: [], pinnedRight: [], groupBy: [], ...over,
});
const F = (region: string | null) => ({ page: region ? { region } : {}, sort: null, funnels: {}, search: "" });
const REGIONS = new Map([["KL", "KL/SEL"], ["NORTHERN", "Northern"]]);

function respond(over: Record<string, unknown>) {
  mockApi.get.mockResolvedValue({
    companies: [{ id: 1, code: "HOUZS", name: "Houzs Century Sdn Bhd" }],
    activeCompanyId: 1,
    canManageDefaults: false,
    canManageLayouts: false,
    defaults: {},
    mine: {},
    myLayouts: {},
    sharedLayouts: {},
    activeViews: {},
    ...over,
  });
}

function Board({ linked }: { linked: Record<string, string> | null }) {
  const [region, setRegion] = useState(linked?.region ?? "");
  const page: ViewsPageFilters = {
    values: region ? { region } : {},
    labels: { region: "Region" },
    options: { region: REGIONS },
    apply: (next) => setRegion("region" in next ? next.region : ""),
    linked,
  };
  return (
    <>
      <ViewsBar table="board" page={page} />
      <button type="button" onClick={() => setRegion("NORTHERN")}>pick northern</button>
      <output data-testid="region">{region || "ALL"}</output>
      <DataTable tableId="board" columns={columns} rows={rows} getRowKey={(r) => r.id} viewBridge={publishViewHandle} />
    </>
  );
}

const headers = () => screen.getAllByRole("columnheader").map((h) => String(h.textContent).trim());
const region = () => screen.getByTestId("region").textContent;

beforeEach(() => {
  localStorage.clear();
  __resetTableLayoutsForTest();
  __resetViewHandlesForTest();
  __resetViewsBarForTest();
  mockApi.put.mockResolvedValue({});
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })),
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ViewsBar", () => {
  it("opens a view: its columns and its filters, and remembers it", async () => {
    respond({
      myLayouts: { board: [{ id: 4, name: "KL week", layout: L({ order: ["d", "a"], hidden: ["b"] }), filters: F("KL") }] },
    });
    await hydrateTableLayouts();
    render(<Board linked={null} />);
    fireEvent.click(await screen.findByRole("button", { name: /KL week/ }));
    await waitFor(() => expect(headers()).toEqual(["Delta", "Alpha"]));
    expect(region()).toBe("KL");
    expect(mockApi.put).toHaveBeenCalledWith(
      "/api/table-layouts/board/active-view",
      expect.objectContaining({ ref: "saved:4" }),
    );
  });

  it("a layout saved before views existed changes columns and keeps the filters on screen", async () => {
    respond({ myLayouts: { board: [{ id: 5, name: "Old layout", layout: L({ order: ["d", "a"], hidden: ["b"] }) }] } });
    await hydrateTableLayouts();
    render(<Board linked={null} />);
    fireEvent.click(screen.getByText("pick northern"));
    fireEvent.click(await screen.findByRole("button", { name: /Old layout/ }));
    await waitFor(() => expect(headers()).toEqual(["Delta", "Alpha"]));
    expect(region()).toBe("NORTHERN");
  });

  it("shows what changed after a filter click, and Revert puts the view back", async () => {
    respond({ myLayouts: { board: [{ id: 4, name: "KL week", layout: L({}), filters: F("KL") }] } });
    await hydrateTableLayouts();
    render(<Board linked={null} />);
    fireEvent.click(await screen.findByRole("button", { name: /KL week/ }));
    await waitFor(() => expect(region()).toBe("KL"));
    expect(screen.queryByTestId("views-changed")).toBeNull();

    fireEvent.click(screen.getByText("pick northern"));
    const bar = await screen.findByTestId("views-changed");
    expect(bar.textContent).toContain("Region KL/SEL → Northern");

    fireEvent.click(screen.getByRole("button", { name: "Revert" }));
    await waitFor(() => expect(region()).toBe("KL"));
    expect(screen.queryByTestId("views-changed")).toBeNull();
  });

  it("Update view saves the columns and filters on screen into the same view", async () => {
    respond({ myLayouts: { board: [{ id: 4, name: "KL week", layout: L({}), filters: F("KL") }] } });
    await hydrateTableLayouts();
    render(<Board linked={null} />);
    fireEvent.click(await screen.findByRole("button", { name: /KL week/ }));
    fireEvent.click(screen.getByText("pick northern"));
    fireEvent.click(await screen.findByRole("button", { name: "Update view" }));
    await waitFor(() =>
      expect(mockApi.put).toHaveBeenCalledWith(
        "/api/table-layouts/board/views/4",
        expect.objectContaining({ filters: expect.objectContaining({ page: { region: "NORTHERN" } }) }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId("views-changed")).toBeNull());
  });

  it("Save as view stores a new view with the filters on screen", async () => {
    respond({});
    mockApi.post.mockResolvedValue({ view: { id: 11, name: "North" } });
    await hydrateTableLayouts();
    render(<Board linked={null} />);
    fireEvent.click(screen.getByText("pick northern"));
    fireEvent.click(await screen.findByRole("button", { name: /Save as view/ }));
    fireEvent.change(screen.getByLabelText("View name"), { target: { value: "North" } });
    fireEvent.click(screen.getByRole("button", { name: /Save view/ }));
    await waitFor(() =>
      expect(mockApi.post).toHaveBeenCalledWith(
        "/api/table-layouts/board/views",
        expect.objectContaining({ name: "North", filters: expect.objectContaining({ page: { region: "NORTHERN" } }) }),
      ),
    );
    expect(await screen.findByRole("button", { name: /North/ })).toBeTruthy();
  });

  it("a view the board can no longer show opens the repair panel instead of applying", async () => {
    respond({
      myLayouts: {
        board: [{ id: 6, name: "East", layout: L({ order: ["a", "gone", "d"] }), filters: F("SABAH") }],
      },
    });
    await hydrateTableLayouts();
    render(<Board linked={null} />);
    fireEvent.click(await screen.findByRole("button", { name: /East/ }));
    const panel = await screen.findByTestId("views-repair");
    expect(panel.textContent).toContain('Column "gone" is no longer on this board');
    expect(panel.textContent).toContain('Region "SABAH" is no longer on this board');
    expect(region()).toBe("ALL");

    fireEvent.click(screen.getByRole("button", { name: /Keep the rest/ }));
    await waitFor(() =>
      expect(mockApi.put).toHaveBeenCalledWith(
        "/api/table-layouts/board/views/6",
        expect.objectContaining({
          layout: expect.objectContaining({ order: ["a", "d"] }),
          filters: expect.objectContaining({ page: {} }),
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId("views-repair")).toBeNull());
  });

  it("a layout manager can save a team view without the column the board lost", async () => {
    respond({
      canManageLayouts: true,
      sharedLayouts: { board: [{ id: 9, name: "SG Order", layout: L({ order: ["a", "gone", "d"] }) }] },
    });
    await hydrateTableLayouts();
    render(<Board linked={null} />);
    fireEvent.click(await screen.findByRole("button", { name: /SG Order/ }));
    await screen.findByTestId("views-repair");
    fireEvent.click(screen.getByRole("button", { name: /Keep the rest/ }));
    await waitFor(() =>
      expect(mockApi.put).toHaveBeenCalledWith(
        "/api/table-layouts/board/shared",
        expect.objectContaining({ name: "SG Order", layout: expect.objectContaining({ order: ["a", "d"] }) }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId("views-repair")).toBeNull());
    expect(screen.getByRole("button", { name: /SG Order/ }).className).not.toContain("text-err");
  });

  it("a team view staff cannot fix opens without the lost column and is not red", async () => {
    respond({
      canManageLayouts: false,
      sharedLayouts: { board: [{ id: 9, name: "SG Order", layout: L({ order: ["d", "gone", "a"], hidden: ["b"] }) }] },
    });
    await hydrateTableLayouts();
    render(<Board linked={null} />);
    const chip = await screen.findByRole("button", { name: /SG Order/ });
    expect(chip.className).not.toContain("text-err");
    fireEvent.click(chip);
    await waitFor(() => expect(headers()).toEqual(["Delta", "Alpha"]));
    expect(screen.queryByTestId("views-repair")).toBeNull();
  });

  it("a built-in view whose team copy names a removed column can be saved without it, but not deleted", async () => {
    respond({
      canManageLayouts: true,
      sharedLayouts: { board: [{ id: 9, name: "sg-order", layout: L({ order: ["d", "gone", "a"] }) }] },
    });
    await hydrateTableLayouts();
    const page: ViewsPageFilters = { values: {}, labels: {}, options: {}, apply: () => undefined, linked: null };
    render(
      <>
        <ViewsBar table="board" page={page} />
        <DataTable
          tableId="board" columns={columns} rows={rows} getRowKey={(r) => r.id} viewBridge={publishViewHandle}
          layoutSeeds={[{ id: "sg-order", label: "SG Order", layout: L({ order: ["a", "d"] }) }]}
        />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /SG Order/ }));
    const panel = await screen.findByTestId("views-repair");
    expect(within(panel).queryByRole("button", { name: /Delete view/ })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: /Keep the rest/ }));
    await waitFor(() =>
      expect(mockApi.put).toHaveBeenCalledWith(
        "/api/table-layouts/board/shared",
        expect.objectContaining({ name: "sg-order", layout: expect.objectContaining({ order: ["d", "a"] }) }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId("views-repair")).toBeNull());
    expect(screen.getByRole("button", { name: /SG Order/ }).className).not.toContain("text-err");
  });

  it("reopens the view the user last used", async () => {
    respond({
      myLayouts: { board: [{ id: 4, name: "KL week", layout: L({ order: ["d", "a"], hidden: ["b"] }), filters: F("KL") }] },
      activeViews: { board: "saved:4" },
    });
    await hydrateTableLayouts();
    render(<Board linked={null} />);
    await waitFor(() => expect(region()).toBe("KL"));
    await waitFor(() => expect(headers()).toEqual(["Delta", "Alpha"]));
  });

  it("a link with its own filters wins over the remembered view", async () => {
    respond({
      myLayouts: { board: [{ id: 4, name: "KL week", layout: L({ order: ["d", "a"], hidden: ["b"] }), filters: F("KL") }] },
      activeViews: { board: "saved:4" },
    });
    await hydrateTableLayouts();
    render(<Board linked={{ region: "NORTHERN" }} />);
    await screen.findByRole("button", { name: /KL week/ });
    expect(region()).toBe("NORTHERN");
    expect(headers()).not.toEqual(["Delta", "Alpha"]);
  });

  it("the Columns drawer keeps its layout picker for a layout manager only", async () => {
    const saved = { board: [{ id: 4, name: "KL week", layout: L({ hidden: ["b"] }), filters: F("KL") }] };
    respond({ myLayouts: saved, canManageLayouts: false });
    await hydrateTableLayouts();
    const staff = render(<Board linked={null} />);
    fireEvent.click(screen.getByRole("button", { name: /Columns/ }));
    const staffDrawer = await screen.findByRole("dialog");
    expect(within(staffDrawer).queryByRole("button", { name: /Layout/ })).toBeNull();
    staff.unmount();

    __resetTableLayoutsForTest();
    respond({ myLayouts: saved, canManageLayouts: true });
    await hydrateTableLayouts();
    render(<Board linked={null} />);
    fireEvent.click(screen.getByRole("button", { name: /Columns/ }));
    const managerDrawer = await screen.findByRole("dialog");
    expect(within(managerDrawer).getByRole("button", { name: /Layout/ })).toBeTruthy();
  });
});
