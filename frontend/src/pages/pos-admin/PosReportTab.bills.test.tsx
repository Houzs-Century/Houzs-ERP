import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type { QueryState } from "../../hooks/useQuery";
import { aggregateSales } from "../../vendor/shared/pos-report";
import type { PosEvent, ReportResponse } from "./posAdminApi";

const q = <T,>(data: T): QueryState<T> => ({ data, loading: false, fetching: false, placeholder: false, error: null, reload: () => {} });

const report: ReportResponse = {
  project: { id: 2435, name: "Balakong", start_date: null, end_date: null },
  filter: { from: null, to: null, terminal: null, salesman: null, status: null },
  options: { terminals: ["T03"], salesmen: ["Booth"] },
  totals: aggregateSales([]),
  stock_left: {},
  stock_location: "w1",
  count: 2,
  bills: [
    { uuid: "b", receipt_no: "T03-000002", sold_at: "2026-12-10T08:00:00Z", terminal_code: "T03", cashier_name: "Ummu", salesman_name: null, status: "VOID", total_sen: 9900, payments: [{ method: "QR", amount_sen: 9900 }], lines: [{ item_code: "PIL-1", description: "Pillow", qty: 1, is_foc: false, amount_sen: 9900 }] },
    { uuid: "a", receipt_no: "T03-000001", sold_at: "2026-12-10T06:00:00Z", terminal_code: "T03", cashier_name: "Ummu", salesman_name: null, status: "PAID", total_sen: 19800, payments: [{ method: "QR", amount_sen: 19800 }], lines: [{ item_code: "AK-HP SL MOB MATT (S) -5F", description: "Happi Sleep foldable mattress", qty: 2, is_foc: false, amount_sen: 19800 }] },
  ],
};

vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("./posAdminApi", async (importOriginal) => {
  const real = await importOriginal<typeof import("./posAdminApi")>();
  return {
    ...real,
    useAdminEvents: () => q([{ project_id: 2435, name: "Balakong", start_date: null, end_date: null, link: {} } as unknown as PosEvent]),
    useSalesReport: () => q(report),
  };
});

import { PosReportTab } from "./PosReportTab";

describe("Sales Report bills", () => {
  test("every bill is listed by its receipt number, and a row opens to its items", () => {
    render(<PosReportTab />);
    expect(screen.getByText("Bills (2)")).toBeTruthy();
    expect(screen.getByText("T03-000001")).toBeTruthy();
    expect(screen.getByText("T03-000002")).toBeTruthy();
    expect(screen.getByText("T03-000002").closest("tr")?.textContent).toContain("VOID");
    expect(screen.queryByText("AK-HP SL MOB MATT (S) -5F")).toBeNull();
    fireEvent.click(screen.getByText("T03-000001"));
    expect(screen.getByText("AK-HP SL MOB MATT (S) -5F")).toBeTruthy();
    expect(screen.getByText("2 units")).toBeTruthy();
  });
});
