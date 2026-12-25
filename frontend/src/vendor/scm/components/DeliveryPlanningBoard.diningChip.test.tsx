import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { RegionChips, regionTabsFrom } from "./DeliveryPlanningBoard";
import { filterOrdersByRegion } from "../lib/delivery-planning-queries";

const serverRegions = [
  { key: "KL", label: "KL/SEL" }, { key: "NORTHERN", label: "Northern" },
  { key: "SOUTHERN", label: "Southern" }, { key: "EAST_COAST", label: "East Coast" },
  { key: "EM", label: "East Malaysia" }, { key: "SG", label: "Singapore" },
  { key: "DINING", label: "Dining" },
];

describe("DINING region chip (owner 2026-12-16)", () => {
  test("renders right after Singapore", () => {
    render(<RegionChips regionTabs={regionTabsFrom(serverRegions)} activeRegion="ALL" onRegionChange={() => undefined} />);
    const labels = screen.getAllByRole("button").map((b) => b.textContent);
    expect(labels).toEqual(["All", "KL/SEL", "Northern", "Southern", "East Coast", "East Malaysia", "Singapore", "Dining"]);
  });

  test("clicking it selects the DINING region, which keeps only dining rows", () => {
    const onRegionChange = vi.fn();
    const tabs = regionTabsFrom(serverRegions);
    render(<RegionChips regionTabs={tabs} activeRegion="ALL" onRegionChange={onRegionChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Dining" }));
    expect(onRegionChange).toHaveBeenCalledWith("DINING");

    const rows = [
      { doc: "dining-only", regions: ["DINING"] },
      { doc: "dining-and-sofa", regions: ["KL", "DINING"] },
      { doc: "sofa", regions: ["KL"] },
    ];
    const known = new Set(tabs.map((t) => t.key));
    expect(filterOrdersByRegion(rows, "DINING", known).map((r) => r.doc)).toEqual(["dining-only", "dining-and-sofa"]);
    expect(filterOrdersByRegion(rows, "KL", known).map((r) => r.doc)).toEqual(["dining-and-sofa", "sofa"]);
    expect(filterOrdersByRegion(rows, "ALL", known)).toHaveLength(3);
  });
});
