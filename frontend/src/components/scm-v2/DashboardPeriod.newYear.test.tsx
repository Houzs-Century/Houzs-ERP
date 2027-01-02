// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useToday } from "../../hooks/useToday";
import { useReportRange } from "../../pages/scm-v2/reports/useReportRange";
import { DashboardPeriodPicker, useDashboardPeriod } from "./DashboardPeriod";

const Where = () => <output data-testid="where">{useLocation().search}</output>;

function Dashboard() {
  const today = useToday();
  const [period, setPeriod] = useDashboardPeriod(today, "from", "to", []);
  return <><p data-testid="range">{period.from} to {period.to}</p><DashboardPeriodPicker period={period} today={today} onChange={setPeriod} /><Where /></>;
}

function Report() {
  const r = useReportRange();
  return <><p data-testid="range">{r.from} to {r.to}</p><button onClick={() => r.setRange("2026-12-01", "2026-12-31")}>This month</button><button onClick={() => r.setRange("2026-11-01", "2026-11-30")}>November</button><Where /></>;
}

const open = (page: React.ReactElement, search = "") => render(<MemoryRouter initialEntries={[`/${search}`]}>{page}</MemoryRouter>);
const range = () => screen.getByTestId("range").textContent;
const where = () => screen.getByTestId("where").textContent;
const newYear = () => {
  vi.setSystemTime(new Date("2026-12-31T16:01:00Z"));
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
};

beforeEach(() => {
  window.sessionStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-31T15:59:00Z"));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("a dashboard left open over New Year", () => {
  it("on This month, moves on to January", () => {
    open(<Dashboard />);
    expect(range()).toBe("2026-12-01 to 2026-12-31");
    newYear();
    expect(range()).toBe("2027-01-01 to 2027-01-01");
  });

  it("on This month picked from the list, moves on too, and keeps no old dates in the address", () => {
    open(<Dashboard />, "?from=2026-10-01&to=2026-10-31");
    fireEvent.change(screen.getByLabelText("Period"), { target: { value: "month" } });
    expect(where()).toBe("");
    newYear();
    expect(range()).toBe("2027-01-01 to 2027-01-01");
  });

  it("on This year, moves on to the new year", () => {
    open(<Dashboard />, "?from=2026-01-01&to=2026-12-31");
    newYear();
    expect(range()).toBe("2027-01-01 to 2027-01-01");
  });

  it("on a month somebody picked, stays there", () => {
    open(<Dashboard />, "?from=2026-10-01&to=2026-10-31");
    newYear();
    expect(range()).toBe("2026-10-01 to 2026-10-31");
  });
});

describe("a finance report over New Year", () => {
  it("picked as This month, moves on in the open tab, and when the tab is opened again", () => {
    const page = open(<Report />);
    fireEvent.click(screen.getByText("This month"));
    newYear();
    expect(range()).toBe("2027-01-01 to 2027-01-01");
    const kept = where()!;
    page.unmount();
    open(<Report />, kept);
    expect(range()).toBe("2027-01-01 to 2027-01-01");
  });

  it("picked as November, stays there", () => {
    open(<Report />);
    fireEvent.click(screen.getByText("November"));
    newYear();
    expect(range()).toBe("2026-11-01 to 2026-11-30");
  });
});
