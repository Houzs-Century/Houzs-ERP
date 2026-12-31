import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const row = (id: number, status: string, employeeName: string, startMin: number, endMin: number, note: string) => ({ id, workDate: `2026-12-0${id}`, startMin, endMin, note, status, rejectReason: status === "REJECTED" ? "Not approved by HR" : null, employeeName, empNo: `ZZ${id}`, reviewedAt: status === "PENDING" ? null : "2026-12-20T02:00:00Z" });
const CLAIMS = {
  month: "2026-12",
  cycle: { from: "2026-11-23", to: "2026-12-22" },
  claims: [
    row(1, "PENDING", "ZZTEST One", 1080, 1200, "Unloading"),
    row(2, "PENDING", "ZZTEST Two", 1140, 1551, "Night setup"),
    row(3, "PENDING", "ZZTEST Three", 1080, 1110, "Packing"),
    row(4, "CONFIRMED", "ZZTEST Four", 1080, 1140, "Packing"),
    row(5, "REJECTED", "ZZTEST Five", 1080, 1140, "Packing"),
  ],
};

vi.mock("../../api/client", async (orig) => ({ ...(await orig<typeof import("../../api/client")>()), api: { get: vi.fn(() => new Promise(() => {})), post: vi.fn(), put: vi.fn() } }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn(async () => true) }) }));
const { asked } = vi.hoisted(() => ({ asked: vi.fn() }));
vi.mock("../../hooks/useQuery", () => ({ useQuery: (key: unknown) => { asked(key); return { data: CLAIMS, loading: false, error: null, reload: vi.fn() }; } }));

import { OtRequestsPage } from "./OtRequestsPage";
import { TimeSpan } from "./HrTablePage";

const show = (path = "/?period=2026-12") => render(<MemoryRouter initialEntries={[path]}><OtRequestsPage canEdit /></MemoryRouter>);
const names = () => [...document.querySelectorAll("tr[data-rowkey]")].map((r) => /ZZTEST [A-Z][a-z]+/.exec(r.textContent)?.[0]);

const scrolled = vi.fn();
beforeEach(() => {
  scrolled.mockReset();
  Element.prototype.scrollIntoView = scrolled;
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(cleanup);

describe("the OT Requests table", () => {
  it("opens on what is waiting, with the shared table's tools and the hours added up", () => {
    show();
    expect(names()).toEqual(["ZZTEST One", "ZZTEST Two", "ZZTEST Three"]);
    expect([...document.querySelectorAll("tr[data-rowkey='1'] td[data-col-key]")].map((td) => td.getAttribute("data-col-key"))).toEqual(["employee", "date", "time", "hours", "note", "status", "actions"]);
    expect(screen.getByRole("button", { name: /Columns/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Export/ })).toBeTruthy();
    expect(within(document.querySelector("tfoot") as HTMLElement).getByText("9h 21m")).toBeTruthy();
  });

  it("says which days the picked payroll month covers", () => {
    show();
    expect(screen.getByText("2026/11/23 – 2026/12/22")).toBeTruthy();
    expect(asked).toHaveBeenLastCalledWith(["attendance-ot-admin", "month=2026-12"]);
  });

  it("does not put another month's days beside the picked month", () => {
    show("/?period=2027-01");
    expect(screen.queryByText("2026/11/23 – 2026/12/22")).toBeNull();
  });

  it("a notice asks for its request and shows the month that pays it", () => {
    show("/?request=4");
    expect(asked).toHaveBeenLastCalledWith(["attendance-ot-admin", "request=4"]);
    expect((screen.getByLabelText("Month") as HTMLInputElement).value).toBe("2026-12");
  });

  it("sorts by hours from the header", () => {
    show();
    fireEvent.click(within(screen.getByRole("columnheader", { name: /Hours/ })).getByText(/^Hours$/));
    expect(names()).toEqual(["ZZTEST Three", "ZZTEST One", "ZZTEST Two"]);
  });

  it("searches the reason and the employee number", async () => {
    show();
    const box = screen.getByPlaceholderText("Search employee or reason");
    fireEvent.change(box, { target: { value: "night" } });
    await vi.waitFor(() => expect(names()).toEqual(["ZZTEST Two"]));
    fireEvent.change(box, { target: { value: "ZZ3" } });
    await vi.waitFor(() => expect(names()).toEqual(["ZZTEST Three"]));
  });

  it("says when a request was reviewed and why it was rejected", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Rejected/ }));
    expect(names()).toEqual(["ZZTEST Five"]);
    const line = document.querySelector('tr[data-rowkey="5"]')?.textContent;
    expect(line).toContain("Reviewed 2026/12/20");
    expect(line).toContain("Not approved by HR");
  });

  it("shows the request a notice opened even when it is no longer waiting", () => {
    show("/?period=2026-12&request=4");
    expect(names()).toContain("ZZTEST Four");
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(document.querySelector('tr[data-rowkey="4"]')?.className).toContain("bg-primary/10");
    expect(document.querySelector('tr[data-rowkey="1"]')?.className).not.toContain("bg-primary/10");
  });
});

describe("the 06:00-22:00 bar", () => {
  it.each([[1140, 1551], [1080, 1401], [1380, 1500], [300, 420]])("%i to %i stays inside its track", (startMin, endMin) => {
    const { container } = render(<TimeSpan startMin={startMin} endMin={endMin} />);
    const bar = container.querySelector<HTMLElement>("[style]")!;
    const left = parseFloat(bar.style.left), width = parseFloat(bar.style.width);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(width).toBeGreaterThanOrEqual(2);
    expect(left + width).toBeLessThanOrEqual(100);
  });
});
