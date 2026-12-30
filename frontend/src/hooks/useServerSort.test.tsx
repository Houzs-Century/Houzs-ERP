import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useServerSort } from "./useServerSort";

describe("useServerSort", () => {
  it("knows the sort after the table's first report, and keeps the page the address names", () => {
    const onChange = vi.fn();
    const { result } = renderHook(() => useServerSort(onChange));
    expect(result.current.sortKnown).toBe(false);
    act(() => result.current.handleSortChange({ key: "name", dir: "desc" }));
    expect(result.current.sortKnown).toBe(true);
    expect(result.current.sortParams).toEqual({ sort_by: "name", sort_dir: "desc" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("goes back to page 1 when the sort changes, not when the same one is reported again", () => {
    const onChange = vi.fn();
    const { result } = renderHook(() => useServerSort(onChange));
    act(() => result.current.handleSortChange(null));
    act(() => result.current.handleSortChange(null));
    expect(onChange).not.toHaveBeenCalled();
    act(() => result.current.handleSortChange({ key: "name", dir: "asc" }));
    act(() => result.current.handleSortChange(null));
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
