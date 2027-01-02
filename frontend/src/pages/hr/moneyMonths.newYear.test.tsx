import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock("../../api/client", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  api: { get: (url: string) => { h.asked.push(url); return new Promise(() => {}); }, post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() },
}));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));

import { AdvancesPage } from "./AdvancesPage";
import { AllowancesPage } from "./AllowancesPage";
import { KpiTab } from "./KpiTab";
import { LaborCostTab } from "./LaborCostTab";
import { OtRequestsPage } from "./OtRequestsPage";
import { OvertimeTab } from "./OvertimeTab";
import { PayrollTab } from "./PayrollTab";
import { TripPayTab } from "./TripPayTab";

beforeEach(() => { h.asked.length = 0; vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const NEW_YEAR = "2026-12-31T15:59:30Z";
const TRIP_MONTH_TURNS = "2026-12-22T15:59:30Z";
const PAGES: [string, string, ReactElement][] = [
  ["Payroll", NEW_YEAR, <PayrollTab />],
  ["KPI", NEW_YEAR, <KpiTab />],
  ["Allowances", NEW_YEAR, <AllowancesPage />],
  ["Advances", NEW_YEAR, <AdvancesPage />],
  ["Labour cost", NEW_YEAR, <LaborCostTab />],
  ["Overtime", NEW_YEAR, <OvertimeTab />],
  ["OT requests", NEW_YEAR, <OtRequestsPage canEdit />],
  ["Trip Pay", TRIP_MONTH_TURNS, <TripPayTab />],
];

it.each(PAGES)("%s stays on the month it opened on over midnight, and January can then be picked", (_name, at, page) => {
  vi.setSystemTime(new Date(at));
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}><MemoryRouter>{page}</MemoryRouter></QueryClientProvider>,
  );
  const month = () => container.querySelector<HTMLInputElement>('input[type="month"]')!;
  expect(month().value).toBe("2026-12");
  act(() => { vi.advanceTimersByTime(90_000); });
  expect(month().value).toBe("2026-12");
  expect(h.asked.filter((url) => url.includes("2027"))).toEqual([]);
  fireEvent.change(month(), { target: { value: "2027-01" } });
  expect(month().value).toBe("2027-01");
  fireEvent.change(month(), { target: { value: "2026-12" } });
  expect(month().value).toBe("2026-12");
});
