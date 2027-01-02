/* THE NO-LOGIN SHARE CALENDAR, MOUNTED — contractor and brand modes.
 *
 * Owner 2026-09-08: the same page serves /c/<token> (contractor) and
 * /b/<token> (brand). What each may see is a SERVER decision; these tests pin
 * what each page SHOWS and ASKS FOR, so a regression that made the contractor
 * page fetch money, or the brand export lose its Confidential footer, is red.
 */
import { notifyManager, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render as mount, screen, waitFor } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShareCalendar } from "./ShareCalendar";
import { queryClient } from "../lib/queryClient";
import { todayMyt } from "../vendor/scm/lib/dates";

const TOKEN = "abcdefghijklmnopqrstuvwx012345_-";

notifyManager.setScheduler(queueMicrotask);
const WithAppClient = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
const render = (page: ReactElement) => mount(page, { wrapper: WithAppClient });

const fetchMock = vi.fn();
const sheets: (string | number)[][][] = [];
const written: string[] = [];
let contractorScope: "month" | "year" = "month";
const pdf = vi.hoisted(() => ({ pages: [] as { orientation: string; texts: string[]; images: string[] }[], saved: [] as string[] }));

vi.mock("jspdf", () => ({
  jsPDF: class {
    internal = { pageSize: { getWidth: () => 297, getHeight: () => 210 } };
    constructor(opts: { orientation: string }) { pdf.pages.push({ orientation: opts.orientation, texts: [], images: [] }); }
    addPage(_f: string, orientation: string) { pdf.pages.push({ orientation, texts: [], images: [] }); }
    setFont() {}
    setFontSize() {}
    text(s: string) { pdf.pages[pdf.pages.length - 1].texts.push(s); }
    addImage(_d: string, format: string) { pdf.pages[pdf.pages.length - 1].images.push(format); }
    output() { return new Blob(["pdf"], { type: "application/pdf" }); }
  },
}));

vi.mock("../lib/xlsx-runtime", () => ({
  utils: {
    aoa_to_sheet: (aoa: (string | number)[][]) => { sheets.push(aoa); return { aoa }; },
    book_new: () => ({ sheets: [] as unknown[] }),
    book_append_sheet: (wb: { sheets: unknown[] }, ws: unknown) => { wb.sheets.push(ws); },
  },
  writeFileXLSX: (_wb: unknown, name: string) => { written.push(name); },
  writeXLSX: () => new ArrayBuffer(0),
  read: () => ({}),
}));

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:zztest");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    if (this.isConnected && this.download.endsWith(".pdf")) pdf.saved.push(this.download);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 600, height: 900, close() {} }));
  sheets.length = 0;
  written.length = 0;
  contractorScope = "month";
  pdf.pages.length = 0;
  pdf.saved.length = 0;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

const todayIso = (): string => todayMyt();

const event = {
  eventId: 7,
  brand: "AKEMI",
  organizer: "HOMELOVE",
  state: null,
  venue: "MID VALLEY",
  boothNo: "3053-3055",
  startDate: todayIso(),
  endDate: todayIso(),
  name: null,
};

function serve(url: string): Promise<Response> {
  if (/\/export\?(month=\d{4}-\d{2}|year=\d{4})$/.test(url)) {
    const brand = url.includes("/brand-calendar/");
    return json({
      ...(brand ? { brand: "AKEMI" } : { contractor: "DREAM ART (M) SDN BHD" }),
      generatedAt: "2026-09-08T10:00:00Z",
      rows: [{ startDate: "2026-09-11", endDate: "2026-09-13", venue: "MID VALLEY", state: "SELANGOR", organizer: "HOMELOVE", brand: "AKEMI", eventType: "ROADSHOW", boothNo: "3053", sizeSqm: 72, ...(brand ? { totalSales: 125000 } : {}) }],
    });
  }
  if (/\/floorplans\?month=\d{4}-\d{2}$/.test(url)) {
    return json({
      brand: "AKEMI",
      generatedAt: "2026-09-08T10:00:00Z",
      events: [
        { eventId: 7, name: null, venue: "MID VALLEY", boothNo: "3053-3055", startDate: "2026-09-11", endDate: "2026-09-13", files: [{ fileId: "t701", fileName: "MV plan.pdf", contentType: "application/pdf", sizeBytes: 2048 }, { fileId: "t702", fileName: "MV plan.jpg", contentType: "image/jpeg", sizeBytes: 4096 }] },
        { eventId: 9, name: "Spice Fair", venue: "SETIA SPICE", boothNo: null, startDate: "2026-09-20", endDate: "2026-09-21", files: [{ fileId: "t901", fileName: "spice.png", contentType: "image/png", sizeBytes: 4096 }] },
      ],
    });
  }
  if (/\/events\/\d+\/floorplan\/t\d+$/.test(url)) {
    const png = url.endsWith("t901");
    return Promise.resolve(new Response(new Blob([new Uint8Array([1, 2, 3])], { type: png ? "image/png" : "image/jpeg" }), { status: 200 }));
  }
  if (url.endsWith("/events/7/floorplan")) {
    return json({ files: [{ fileId: "t701", fileName: "MV plan.pdf", contentType: "application/pdf", sizeBytes: 2048 }] });
  }
  if (url.endsWith("/events/7")) return json(url.includes("/brand-calendar/") ? { sizeSqm: 72, totalSales: 125000 } : { sizeSqm: 72 });
  if (url.includes("/brand-calendar/")) return json({ brand: "AKEMI", events: [event] });
  return json({ contractor: "DREAM ART (M) SDN BHD", exportScope: contractorScope, events: [event] });
}

describe("ShareCalendar", () => {
  it("region: the panel shows booth, display floorplan and stock out record, each viewable and downloadable, never size or money", async () => {
    window.history.pushState({}, "", `/t/${TOKEN}`);
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/events/7/floorplan")) return json({ files: [{ fileId: "t701", fileName: "display.jpg", contentType: "image/jpeg", sizeBytes: 2048 }] });
      if (url.endsWith("/events/7/stockout")) return json({ files: [{ fileId: "t801", fileName: "stock out.jpg", contentType: "image/jpeg", sizeBytes: 4096 }] });
      if (url.endsWith("/events/7/schedule")) return json({ files: [{ fileId: "s901", fileName: "handbook.png", contentType: "image/png", sizeBytes: null }], remark: "Setup 10pm after mall closes" });
      if (/\/export\?month=\d{4}-\d{2}$/.test(url)) {
        return json({ region: "Sabah & Sarawak", generatedAt: "2026-12-10T10:00:00Z", rows: [{ startDate: "2026-12-11", endDate: "2026-12-13", venue: "SICC", state: "Sabah", organizer: "MEGAHOME", brand: "AKEMI", eventType: "Exhibition", boothNo: "A12", sizeSqm: 72 }] });
      }
      return json({ region: "Sabah & Sarawak", events: [{ ...event, state: "Sabah", venue: "SICC" }] });
    });
    render(<ShareCalendar mode="region" />);
    expect(await screen.findByText("Sabah & Sarawak")).toBeTruthy();
    expect(screen.getByText(/All confirmed events in this region/)).toBeTruthy();
    fireEvent.click(await screen.findByText(/Booth 3053-3055/));
    expect(await screen.findByText("display.jpg")).toBeTruthy();
    expect(screen.getByText("stock out.jpg")).toBeTruthy();
    expect(screen.getByText("Display floorplan")).toBeTruthy();
    expect(screen.getByText("Stock out transfer record")).toBeTruthy();
    expect(screen.getByText("3053-3055")).toBeTruthy();
    expect(screen.queryByText("Size")).toBeNull();
    expect(screen.queryByText("Total sales")).toBeNull();
    const hrefs = screen.getAllByText("Download").map((a) => a.closest("a")?.getAttribute("href") ?? "");
    expect(hrefs[0]).toMatch(/\/region-calendar\/[^/]+\/events\/7\/floorplan\/t701\?download=1$/);
    expect(hrefs[1]).toMatch(/\/region-calendar\/[^/]+\/events\/7\/stockout\/t801\?download=1$/);
    expect(hrefs[2]).toMatch(/\/region-calendar\/[^/]+\/events\/7\/schedule\/s901\?download=1$/);
    expect(screen.getByText("Setup & dismantle schedule")).toBeTruthy();
    expect(screen.getByText("handbook.png")).toBeTruthy();
    expect(screen.getByText("Setup 10pm after mall closes")).toBeTruthy();
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.every((u) => u.includes("/region-calendar/"))).toBe(true);
    expect(urls.some((u) => u.endsWith("/events/7"))).toBe(false);

    fireEvent.click(screen.getByLabelText("Close"));
    fireEvent.click(screen.getByText("Export to Excel"));
    await waitFor(() => expect(written.length).toBe(1));
    expect(written[0]).toMatch(/^Sabah & Sarawak schedule /);
    expect(sheets[0][0]).toEqual(["Start", "End", "Venue", "State", "Organizer", "Brand", "Type", "Booth", "Size (sqm)"]);
  });

  it("contractor: tapping an event opens its unfilled floorplan and its size, never money", async () => {
    window.history.pushState({}, "", `/c/${TOKEN}`);
    fetchMock.mockImplementation((input: RequestInfo | URL) => serve(String(input)));
    render(<ShareCalendar mode="contractor" />);
    fireEvent.click(await screen.findByText(/Booth 3053-3055/));
    expect(await screen.findByText("MV plan.pdf")).toBeTruthy();
    expect(screen.getByText("Unfilled floorplan")).toBeTruthy();
    expect(await screen.findByText("72 sqm")).toBeTruthy();
    expect(screen.getByText("Booth")).toBeTruthy();
    expect(screen.getByText("3053-3055")).toBeTruthy();
    expect(screen.queryByText("Total sales")).toBeNull();
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.every((u) => u.includes("/contractor-calendar/"))).toBe(true);
    expect(screen.getByText("Download").closest("a")?.getAttribute("href")).toMatch(/\/events\/7\/floorplan\/t701\?download=1$/);
  });

  it("brand: the panel shows the display floorplan, size and total sales", async () => {
    window.history.pushState({}, "", `/b/${TOKEN}`);
    fetchMock.mockImplementation((input: RequestInfo | URL) => serve(String(input)));
    render(<ShareCalendar mode="brand" />);
    expect(await screen.findByText("AKEMI")).toBeTruthy();
    fireEvent.click(await screen.findByText(/Booth 3053-3055/));
    expect(await screen.findByText("MV plan.pdf")).toBeTruthy();
    expect(screen.getByText("Display floorplan")).toBeTruthy();
    expect(screen.getByText("72 sqm")).toBeTruthy();
    expect(screen.getByText("RM 125,000.00")).toBeTruthy();
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.every((u) => u.includes("/brand-calendar/"))).toBe(true);
  });

  it("export: asks for the month on screen; contractor gets nine columns (Start and End split); brand adds Total Sales and a Confidential footer", async () => {
    window.history.pushState({}, "", `/c/${TOKEN}`);
    fetchMock.mockImplementation((input: RequestInfo | URL) => serve(String(input)));
    const { unmount } = render(<ShareCalendar mode="contractor" />);
    await screen.findByText(/Booth 3053-3055/);
    fireEvent.click(screen.getByText("Export to Excel"));
    await waitFor(() => expect(written.length).toBe(1));
    const thisMonth = todayMyt().slice(0, 7);
    expect(fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("/export"))).toEqual([
      expect.stringMatching(new RegExp(`/contractor-calendar/.*/export\\?month=${thisMonth}$`)),
    ]);
    expect(sheets[0][0]).toEqual(["Start", "End", "Venue", "State", "Organizer", "Brand", "Type", "Booth", "Size (sqm)"]);
    expect(sheets[0][1]).toEqual(["2026-09-11", "2026-09-13", "MID VALLEY", "SELANGOR", "HOMELOVE", "AKEMI", "ROADSHOW", "3053", 72]);
    expect(sheets[0].flat()).not.toContain("Confidential");
    expect(written[0]).toMatch(/^DREAM ART \(M\) SDN BHD schedule .*\.xlsx$/);
    unmount();

    window.history.pushState({}, "", `/b/${TOKEN}`);
    render(<ShareCalendar mode="brand" />);
    await screen.findByText(/Booth 3053-3055/);
    expect(screen.queryByText("Export to Excel")).toBeNull();
    fireEvent.click(screen.getByText("Export"));
    fireEvent.click(screen.getByText("Event List"));
    await waitFor(() => expect(written.length).toBe(2));
    const brandSheet = sheets[1];
    expect(brandSheet[0]).toEqual(["Start", "End", "Venue", "State", "Organizer", "Brand", "Type", "Booth", "Size (sqm)", "Total Sales (RM)"]);
    expect(brandSheet[1][9]).toBe(125000);
    expect(brandSheet.slice(-3).map((r) => String(r[0]))).toEqual([
      "Brand: AKEMI",
      expect.stringMatching(/^Generated: /),
      "Confidential",
    ]);
  });

  it("brand: Display Floorplan builds a PDF with one page per IMAGE, headed by the event, oldest first; PDF uploads are skipped", async () => {
    window.history.pushState({}, "", `/b/${TOKEN}`);
    fetchMock.mockImplementation((input: RequestInfo | URL) => serve(String(input)));
    render(<ShareCalendar mode="brand" />);
    await screen.findByText(/Booth 3053-3055/);
    fireEvent.click(screen.getByText("Export"));
    fireEvent.click(screen.getByText("Display Floorplan"));
    await waitFor(() => expect(pdf.saved.length).toBe(1));
    expect(pdf.saved[0]).toMatch(/^AKEMI display floorplans .+\.pdf$/);
    expect(pdf.pages.map((p) => p.images)).toEqual([["JPEG"], ["PNG"]]);
    expect(pdf.pages.map((p) => p.orientation)).toEqual(["portrait", "portrait"]);
    expect(pdf.pages[0].texts).toEqual(["MID VALLEY", "2026/09/11 – 2026/09/13  ·  Booth 3053-3055"]);
    expect(pdf.pages[1].texts).toEqual(["Spice Fair", "2026/09/20 – 2026/09/21  ·  SETIA SPICE"]);
    const fetched = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => /\/floorplan\/t\d+$/.test(u));
    expect(fetched.map((u) => u.slice(u.lastIndexOf("/") + 1))).toEqual(["t702", "t901"]);
    expect(pdf.pages.flatMap((p) => p.texts).join(" ")).not.toContain("Total");
  });

  it("contractor marked 'whole year': one press exports the year on screen, named after the year", async () => {
    contractorScope = "year";
    window.history.pushState({}, "", `/c/${TOKEN}`);
    fetchMock.mockImplementation((input: RequestInfo | URL) => serve(String(input)));
    render(<ShareCalendar mode="contractor" />);
    await screen.findByText(/Booth 3053-3055/);
    fireEvent.click(screen.getByText("Export to Excel"));
    await waitFor(() => expect(written.length).toBe(1));
    const y = todayMyt().slice(0, 4);
    expect(fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("/export"))).toEqual([
      expect.stringMatching(new RegExp(`/contractor-calendar/.*/export\\?year=${y}$`)),
    ]);
    expect(written[0]).toBe(`DREAM ART (M) SDN BHD schedule ${y}.xlsx`);
  });

  it("contractor: no Display Floorplan option — the export is Excel only", async () => {
    window.history.pushState({}, "", `/c/${TOKEN}`);
    fetchMock.mockImplementation((input: RequestInfo | URL) => serve(String(input)));
    render(<ShareCalendar mode="contractor" />);
    await screen.findByText(/Booth 3053-3055/);
    expect(screen.getByText("Export to Excel")).toBeTruthy();
    expect(screen.queryByText("Display Floorplan")).toBeNull();
    expect(screen.queryByText("Event List")).toBeNull();
  });

  it("opens on the Malaysian month: 01:30 on 1 December in Malaysia is December, not November", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T17:30:00Z"));
    try {
      window.history.pushState({}, "", `/c/${TOKEN}`);
      fetchMock.mockImplementation((input: RequestInfo | URL) => serve(String(input)));
      render(<ShareCalendar mode="contractor" />);
      fireEvent.click(await screen.findByText("Export to Excel"));
      await waitFor(() => expect(written.length).toBe(1));
      expect(fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("/export"))).toEqual([
        expect.stringMatching(/\/export\?month=2026-12$/),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the organizer on the calendar bar (the server has already masked Solo shows)", async () => {
    window.history.pushState({}, "", `/c/${TOKEN}`);
    fetchMock.mockImplementation((input: RequestInfo | URL) => serve(String(input)));
    render(<ShareCalendar mode="contractor" />);
    expect(await screen.findByText(/HOMELOVE/)).toBeTruthy();
  });

  it("shows a friendly message for an invalid or revoked link", async () => {
    window.history.pushState({}, "", `/b/${TOKEN}`);
    fetchMock.mockImplementation(() => json({ error: "unknown_link" }, 404));
    render(<ShareCalendar mode="brand" />);
    expect(await screen.findByText(/not valid/i)).toBeTruthy();
  });
});

describe("ShareCalendar re-reading", () => {
  const MINUTE = 60_000;
  const flush = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const list = (venue: string) => json({ contractor: "DREAM ART (M) SDN BHD", exportScope: "month", events: [{ ...event, venue }] });
  const refreshButton = () => screen.getByRole("button", { name: "Refresh" });
  const turnTab = (state: DocumentVisibilityState) => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T06:05:00Z"));
    window.history.pushState({}, "", `/c/${TOKEN}`);
    fetchMock.mockReset();
    fetchMock.mockImplementation(() => list("OLD HALL"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fetchMock.mockReset();
  });

  it.each(["contractor", "brand", "region"] as const)("%s: asks again after 5 minutes, not before", async (mode) => {
    render(<ShareCalendar mode={mode} />);
    await flush(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await flush(5 * MINUTE - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await flush(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Last read 2026/12/23 14:10")).toBeTruthy();
  });

  it("Refresh reads at once and moves the shown time", async () => {
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    expect(screen.getByText("Last read 2026/12/23 14:05")).toBeTruthy();
    await flush(2 * MINUTE);
    fetchMock.mockImplementation(() => list("NEW HALL"));
    refreshButton().focus();
    fireEvent.click(refreshButton());
    fireEvent.click(screen.getByRole("button", { name: "Refreshing…" }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await flush(0);
    expect(screen.getByText(/NEW HALL/)).toBeTruthy();
    expect(screen.getByText("Last read 2026/12/23 14:07")).toBeTruthy();
    expect(document.activeElement).toBe(refreshButton());
  });

  it.each([
    ["the server fails", () => json({}, 500), /Could not load the schedule/],
    ["the network is down", () => Promise.reject(new TypeError("offline")), /Could not load the schedule/],
    ["the link was killed", () => json({ error: "unknown_link" }, 404), /not valid/],
  ])("a Refresh that fails because %s says so and keeps the old list and time, until a read works", async (_why, answer, message) => {
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    await flush(2 * MINUTE);
    fetchMock.mockImplementation(answer);
    fireEvent.click(refreshButton());
    await flush(0);
    expect(screen.getByRole("alert").textContent).toMatch(message);
    expect(screen.getByText(/OLD HALL/)).toBeTruthy();
    expect(screen.getByText("Last read 2026/12/23 14:05")).toBeTruthy();
    fetchMock.mockImplementation(() => list("NEW HALL"));
    await flush(5 * MINUTE);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Last read 2026/12/23 14:12")).toBeTruthy();
  });

  it("an automatic read still in flight cannot put its older list over the refreshed one", async () => {
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    let answerSlowRead: (res: Response) => void = () => {};
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { answerSlowRead = resolve; }));
    await flush(5 * MINUTE);
    await flush(MINUTE);
    fetchMock.mockImplementation(() => list("NEW HALL"));
    fireEvent.click(refreshButton());
    await flush(0);
    answerSlowRead(await list("STALE HALL"));
    await flush(0);
    expect(screen.getByText(/NEW HALL/)).toBeTruthy();
    expect(screen.queryByText(/STALE HALL/)).toBeNull();
    expect(screen.getByText("Last read 2026/12/23 14:11")).toBeTruthy();
  });

  it("another month shows at once from the list already read, without asking again", async () => {
    fetchMock.mockImplementation(() => json({ contractor: "DREAM ART (M) SDN BHD", events: [{ ...event, venue: "MARCH HALL", startDate: "2027-03-15", endDate: "2027-03-15" }] }));
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    expect(screen.queryByText(/MARCH HALL/)).toBeNull();
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByLabelText("Next month"));
    expect(screen.getByText(/MARCH HALL/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a hidden tab reads nothing, and reads once when it is looked at again", async () => {
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    turnTab("hidden");
    await flush(25 * MINUTE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    turnTab("visible");
    await flush(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Last read 2026/12/23 14:30")).toBeTruthy();
    await flush(5 * MINUTE - 1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a phone that slept with its timers frozen reads once on waking", async () => {
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    turnTab("hidden");
    vi.setSystemTime(new Date("2026-12-23T09:05:00Z"));
    turnTab("visible");
    await flush(MINUTE);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Last read 2026/12/23 17:05")).toBeTruthy();
  });

  it("coming back to a list under 5 minutes old reads nothing", async () => {
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    turnTab("hidden");
    await flush(4 * MINUTE);
    turnTab("visible");
    await flush(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a Refresh that fails late never labels a newer list", async () => {
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    await flush(4 * MINUTE);
    let failSlowRead: (why: Error) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((_resolve, reject) => { failSlowRead = reject; }));
    fetchMock.mockImplementation(() => list("NEW HALL"));
    fireEvent.click(refreshButton());
    await flush(2 * MINUTE);
    failSlowRead(new TypeError("offline"));
    await flush(0);
    expect(screen.getByRole("alert").textContent).toMatch(/still the earlier list/);
    expect(screen.queryByText(/NEW HALL/)).toBeNull();
    expect(screen.getByText("Last read 2026/12/23 14:05")).toBeTruthy();
    await flush(5 * MINUTE);
    expect(screen.getByText(/NEW HALL/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a first load that failed gives way to the list as soon as a read works", async () => {
    fetchMock.mockImplementation(() => json({}, 500));
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    expect(screen.getByText(/Could not load the schedule/)).toBeTruthy();
    fetchMock.mockImplementation(() => list("NEW HALL"));
    await flush(5 * MINUTE);
    expect(screen.getByText(/NEW HALL/)).toBeTruthy();
    expect(screen.queryByText(/Could not load the schedule/)).toBeNull();
  });

  it("a Refresh nobody answers gives up, says so and frees the button", async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("late", "TimeoutError")));
    }));
    fireEvent.click(refreshButton());
    await flush(0);
    expect(screen.getByRole("button", { name: "Refreshing…" })).toBeTruthy();
    deadline.abort();
    await flush(0);
    expect(refreshButton().getAttribute("aria-disabled")).toBe("false");
    expect(screen.getByRole("alert").textContent).toMatch(/Could not load the schedule/);
    expect(screen.getByText(/OLD HALL/)).toBeTruthy();
  });

  it("a failed Refresh asks once, and a second failure is announced again", async () => {
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    fetchMock.mockImplementation(() => json({}, 500));
    fireEvent.click(refreshButton());
    await flush(MINUTE);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstAlert = screen.getByRole("alert");
    fireEvent.click(refreshButton());
    await flush(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("alert")).not.toBe(firstAlert);
  });

  it("a good Refresh is announced politely, even within the same minute", async () => {
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    const status = screen.getByRole("status");
    const before = status.firstChild;
    await flush(1000);
    fireEvent.click(refreshButton());
    await flush(0);
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Last read 2026/12/23 14:05");
    expect(status.firstChild).not.toBe(before);
  });

  it("an automatic read that fails keeps the list and its time, with no message", async () => {
    render(<ShareCalendar mode="contractor" />);
    await flush(0);
    fetchMock.mockImplementation(() => json({}, 500));
    await flush(5 * MINUTE);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/OLD HALL/)).toBeTruthy();
    expect(screen.getByText("Last read 2026/12/23 14:05")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("left open over New Year, moves on to January, and Today comes back to it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-31T15:59:00Z"));
      window.history.pushState({}, "", `/c/${TOKEN}`);
      fetchMock.mockImplementation((input: RequestInfo | URL) => serve(String(input)));
      render(<ShareCalendar mode="contractor" />);
      await screen.findByText(/December 2026/);
      vi.setSystemTime(new Date("2026-12-31T16:01:00Z"));
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      await screen.findByText(/January 2027/);
      fireEvent.click(screen.getByRole("button", { name: /Previous/ }));
      await screen.findByText(/December 2026/);
      fireEvent.click(screen.getByRole("button", { name: "Today" }));
      await screen.findByText(/January 2027/);
    } finally { vi.useRealTimers(); }
  });
});
