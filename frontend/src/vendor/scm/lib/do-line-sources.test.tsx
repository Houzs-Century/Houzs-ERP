import { beforeEach, describe, expect, test, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const fetcher = vi.hoisted(() => vi.fn());
vi.mock("./authed-fetch", () => ({ authedFetch: fetcher }));

const { useDoLinesWithSources, doDetailPath, doLinesForPrint } = await import("./do-line-sources");

const { doLineScreenText } = await import("../../../../../shared/src/lib/do-line-facts");

type Line = { id: string; source_pos?: string[]; racks?: string[] };
const LINES: Line[] = [{ id: "dl-1", source_pos: [], racks: [] }];
const read = (at: number, isFetching: boolean, pending: boolean) => ({ data: { sources_pending: pending }, dataUpdatedAt: at, isFetching });
const answer = (po: string) => ({ sources: [{ id: "dl-1", source_pos: [po], source_adj: false, racks: ["A-01"], rack_suggested: false, source_chains: [], source_state: "worked_out" }] });

const mount = (first: ReturnType<typeof read>) => {
  const qc = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return renderHook(({ d }) => useDoLinesWithSources("do-1", null, d, LINES), { wrapper, initialProps: { d: first } });
};

beforeEach(() => fetcher.mockReset());

describe("useDoLinesWithSources", () => {
  test("the order is asked for without its sources", () => {
    expect(doDetailPath("do-1")).toBe("/delivery-orders-mfg/do-1?sources=later");
  });

  test("nothing to come: ready at once, no second request", () => {
    const { result } = mount(read(1, false, false));
    expect(result.current.state).toBe("ready");
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("loading until the sources arrive, then on the lines", async () => {
    fetcher.mockResolvedValue(answer("PO-1"));
    const { result } = mount(read(1, false, true));
    expect(result.current.state).toBe("loading");
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.lines[0]).toMatchObject({ source_pos: ["PO-1"], racks: ["A-01"] });
  });

  test("the order is read again: the old source is not shown while the new one is worked out", async () => {
    fetcher.mockResolvedValueOnce(answer("PO-1"));
    const { result, rerender } = mount(read(1, false, true));
    await waitFor(() => expect(result.current.state).toBe("ready"));
    rerender({ d: read(1, true, true) });
    expect(result.current.state).toBe("loading");
    fetcher.mockResolvedValueOnce(answer("PO-2"));
    rerender({ d: read(2, false, true) });
    expect(result.current.state).toBe("loading");
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.lines[0]!.source_pos).toEqual(["PO-2"]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test("the PO raised for the SO line is held back until the goods are known to name no source", async () => {
    fetcher.mockResolvedValue({ sources: [{ ...answer("PO-1").sources[0], source_pos: [] }] });
    const raised = [{ id: "dl-1", so_po_numbers: ["PO-RAISED"] }];
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useDoLinesWithSources("do-1", null, read(1, false, true), raised), { wrapper });
    expect(doLineScreenText(result.current.lines[0]!)).toBeNull();
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(doLineScreenText(result.current.lines[0]!)).toBe("PO: PO-RAISED");
  });

  test("a failed read says so, and Try again asks once more", async () => {
    fetcher.mockRejectedValueOnce(Object.assign(new Error("no"), { status: 403 }));
    const { result } = mount(read(1, false, true));
    await waitFor(() => expect(result.current.state).toBe("unavailable"));
    fetcher.mockResolvedValueOnce(answer("PO-1"));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.state).toBe("ready"));
  });
});

describe("doLinesForPrint", () => {
  test("the paper gets the PO and rack read at that moment", async () => {
    fetcher.mockResolvedValue(answer("PO-9"));
    expect(await doLinesForPrint("do-1", null, LINES)).toMatchObject([{ id: "dl-1", source_pos: ["PO-9"], racks: ["A-01"] }]);
    expect(fetcher.mock.calls[0]?.[0]).toBe("/delivery-orders-mfg/do-1/sources");
  });

  test("no paper with blank columns: a failed read and a changed order both throw", async () => {
    fetcher.mockRejectedValueOnce(new Error("down"));
    await expect(doLinesForPrint("do-1", null, LINES)).rejects.toThrow("down");
    fetcher.mockResolvedValueOnce({ sources: [] });
    await expect(doLinesForPrint("do-1", null, LINES)).rejects.toThrow("has changed");
  });
});
