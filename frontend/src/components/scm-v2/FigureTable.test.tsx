import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const device = vi.hoisted(() => ({ phone: true }));
vi.mock("../../hooks/useSmallViewport", () => ({ useSmallViewport: () => device.phone }));
import { FigureTable, type Figure } from "./FigureTable";

interface Shop { name: string; sales: number; orders: number; rent: number; clerk: string }
const SHOPS: Shop[] = Array.from({ length: 12 }, (_, i) => ({ name: `Shop ${i + 1}`, sales: 1000 - i, orders: i + 1, rent: 50 + i, clerk: `Clerk ${i + 1}` }));
const FIGURES: Array<Figure<Shop>> = [
  { k: "name", label: "Shop", phone: "name", left: true, cell: (s) => s.name, total: "Total" },
  { k: "sales", label: "Sales", phone: "main", cell: (s) => s.sales, total: 11934 },
  { k: "orders", label: "Orders", phone: "line", cell: (s) => s.orders, say: (s) => (s.orders === 1 ? null : `${s.orders} orders`) },
  { k: "rent", label: "Rent", phone: "more", cell: (s) => `RM ${s.rent}` },
  { k: "clerk", label: "Clerk", phone: "off", cell: (s) => s.clerk },
];
const show = (o: Partial<Parameters<typeof FigureTable<Shop>>[0]> = {}) => {
  const onRow = vi.fn();
  render(<FigureTable rows={SHOPS} figures={FIGURES} rowKey={(s) => s.name} onRow={onRow} rowAction="Open the shop" sort={null} empty="No shop." {...o} />);
  return onRow;
};

beforeEach(() => { device.phone = true; });

describe("FigureTable on a computer", () => {
  it("is one full table, every figure a column, and a row opens on a click", () => {
    device.phone = false;
    const onRow = show();
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Shop", "Sales", "Orders", "Rent", "Clerk"]);
    fireEvent.click(screen.getByText("Shop 3"));
    expect(onRow).toHaveBeenCalledWith(SHOPS[2]);
  });
});

describe("FigureTable on a phone", () => {
  it("has no table to drag sideways: a name, one figure and a line of words per row", () => {
    show();
    expect(screen.queryByRole("table")).toBeNull();
    const row = screen.getByRole("button", { name: /^Shop 2/ });
    expect(row.textContent).toBe("Shop 29992 orders");
    expect(screen.queryByText("Clerk 2")).toBeNull();
    expect(screen.queryByText("RM 51")).toBeNull();
  });

  it("leaves a fact out where it has nothing to say", () => {
    show();
    expect(screen.getByRole("button", { name: /^Shop 1\b/ }).textContent).toBe("Shop 11000");
  });

  it("unfolds the rest of a row on a tap, with a button that says what opening it does", () => {
    const onRow = show();
    fireEvent.click(screen.getByRole("button", { name: /^Shop 2/ }));
    expect(screen.getByText("RM 51")).toBeTruthy();
    expect(onRow).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open the shop" }));
    expect(onRow).toHaveBeenCalledWith(SHOPS[1]);
  });

  it("opens the row straight away when nothing is folded", () => {
    const onRow = show({ figures: FIGURES.filter((f) => f.phone !== "more") });
    fireEvent.click(screen.getByRole("button", { name: /^Shop 2/ }));
    expect(onRow).toHaveBeenCalledWith(SHOPS[1]);
  });

  it("starts with the first rows, says how many there are, and the total covers all of them", () => {
    show();
    expect(screen.queryByText("Shop 9")).toBeNull();
    expect(screen.getByText("Total of all 12")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all 12" }));
    expect(screen.getByText("Shop 12")).toBeTruthy();
  });

  it("sorts from a list, and the figure sorted by becomes the main one", () => {
    const onSort = vi.fn();
    show({ sort: { state: { key: "orders", dir: "desc" }, onSort } });
    expect(screen.getByRole("button", { name: /^Shop 2/ }).textContent).toBe("Shop 22Sales 999");
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "sales" } });
    expect(onSort).toHaveBeenCalledWith("sales");
    expect(within(screen.getByLabelText("Sort by")).queryByText("Clerk")).toBeNull();
  });

  it("opens the rows one level down under their row", () => {
    show({ onRow: null, rowAction: null, under: (s) => [{ ...s, name: `${s.name}, stall A`, sales: 7 }] });
    fireEvent.click(screen.getByRole("button", { name: /^Shop 2/ }));
    expect(screen.getByText("Shop 2, stall A")).toBeTruthy();
  });

  it("says why when there is nothing", () => {
    show({ rows: [] });
    expect(screen.getByText("No shop.")).toBeTruthy();
  });
});
