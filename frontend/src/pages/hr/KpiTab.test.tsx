import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyEmployeeInput } from "../../vendor/shared/hr-employee";
import type { Employee, KpiPerson, KpiReviewRow } from "./hrApi";

const { saveKpiReview, reload, seed } = vi.hoisted(() => ({ saveKpiReview: vi.fn(), reload: vi.fn(), seed: { reviews: [] as unknown[], byEmployee: new Map<number, unknown>() } }));
const q = <T,>(data: T) => ({ data, loading: false, fetching: false, placeholder: false, error: null, reload });

const person = (id: number, name: string, position: string): Employee => ({
  ...emptyEmployeeInput("2026-01-01"), id, empNo: `EMP-0${id}`, name, position, userName: null, userEmail: null, departmentName: null, updatedAt: "",
});
const EMPLOYEES = [
  person(1, "Lead One", "Warehouse Store Supervisor"),
  person(2, "Crew Two", "Warehouse Crew"),
  person(3, "Crew Three", "Warehouse Crew"),
  person(4, "Driver Four", "Lorry Driver"),
  { ...person(5, "Leaver Five", "Lorry Driver"), status: "RESIGNED" as const, resignedOn: "2026-12-16" },
  person(6, "Joiner Six", "Lorry Driver"),
];
const PEOPLE: KpiPerson[] = [1, 2, 3, 4, 5].map((employeeId) => ({ employeeId, share: employeeId === 5 ? { days: 24, of: 30 } : null }));
const CONFIG = {
  metrics: [{ id: 1, name: "Accuracy", target: "", weightBp: 10000, sortOrder: 0, active: true }],
  tiers: [
    { id: 1, minScoreX100: 400, maxScoreX100: 500, label: "Exceeds", supervisorAmountSen: 50000, staffAmountSen: 7500, sortOrder: 0 },
    { id: 2, minScoreX100: 0, maxScoreX100: 399, label: "Below", supervisorAmountSen: 0, staffAmountSen: 0, sortOrder: 1 },
  ],
  canManage: true,
};
const SCORES = [{ week: 1, metricId: 1, ratingX100: 400 }];
const review = (employeeId: number, over: Partial<KpiReviewRow>): KpiReviewRow => ({
  id: employeeId, employeeId, period: "2026-12", role: "STAFF", status: "DRAFT", scores: SCORES, finalScoreX100: 400, tierLabel: "Exceeds", amountSen: 7500, empNo: "", name: "", ...over,
});
const NO_REVIEW = { review: null, locked: false, canManage: true };
const LEAD = review(1, { role: "SUPERVISOR", status: "CONFIRMED", amountSen: 50000 });

vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("./hrApi", () => ({
  useEmployees: () => q({ employees: EMPLOYEES, canManage: true }),
  useKpiConfig: () => q(CONFIG),
  useKpiReviews: () => q({ period: "2026-12", people: PEOPLE, reviews: seed.reviews, locked: false, canManage: true }),
  useKpiReview: (id: number) => q(seed.byEmployee.get(id) ?? NO_REVIEW),
  saveKpiReview,
  confirmKpiReview: vi.fn(),
  unconfirmKpiReview: vi.fn(),
  seedKpiDefault: vi.fn(),
}));

import { KpiTab } from "./KpiTab";

const show = (reviews: KpiReviewRow[]) => {
  seed.reviews = reviews;
  seed.byEmployee = new Map(reviews.map((r) => [r.employeeId, { ...NO_REVIEW, review: r }]));
  render(<MemoryRouter initialEntries={["/hr/employees?tab=kpi&period=2026-12"]}><KpiTab /></MemoryRouter>);
};
const openCopy = () => {
  fireEvent.click(screen.getByText("Lead One"));
  fireEvent.click(screen.getByRole("button", { name: "Copy to others" }));
};
const group = (position: string) => within(screen.getByRole("region", { name: position }));
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save as drafts" }));

beforeEach(() => {
  saveKpiReview.mockReset().mockResolvedValue({ id: 9 });
});
afterEach(cleanup);

describe("KpiTab", () => {
  it("shows what each person is paid, and keeps confirmed apart from draft", () => {
    show([LEAD, review(2, {})]);
    expect(screen.getByText(/in draft/).textContent).toMatch(/500\.00 confirmed, .*75\.00 in draft/);
  });

  it("lists the month's payroll: a leaver is on it, someone who joined after the cycle is not", () => {
    show([LEAD]);
    expect(screen.getByText("Leaver Five")).toBeTruthy();
    expect(screen.queryByText("Joiner Six")).toBeNull();
  });

  it("shows a leaver the part of the amount the payslip pays", () => {
    show([LEAD, review(5, {})]);
    expect(screen.getByText(/in draft/).textContent).toContain("60.00 in draft");
    openCopy();
    fireEvent.click(screen.getByLabelText("Leaver Five"));
    expect(screen.getByText(/1 selected/).textContent).toContain("60.00");
    expect(screen.getAllByText("Left 2026/12/16, paid 24 of 30 days")).toHaveLength(2);
  });

  it("starts a person who is not a supervisor on the storekeeper amounts", () => {
    show([LEAD]);
    fireEvent.click(screen.getByText("Crew Two"));
    expect(screen.getByLabelText<HTMLSelectElement>("Pay scale").value).toBe("STAFF");
  });

  it("copies the scores to a whole position on the amounts picked for it", async () => {
    show([LEAD]);
    openCopy();
    fireEvent.click(group("Warehouse Crew").getByLabelText("All Warehouse Crew"));
    expect(screen.getByText(/2 selected/).textContent).toContain("150.00");
    fireEvent.click(group("Warehouse Crew").getByRole("button", { name: /^Supervisor/ }));
    expect(screen.getByText(/2 selected/).textContent).toContain("1,000.00");
    fireEvent.change(screen.getByLabelText("Pay scale for Crew Three"), { target: { value: "STAFF" } });
    expect(screen.getByText(/2 selected/).textContent).toContain("575.00");
    save();
    await waitFor(() => expect(saveKpiReview).toHaveBeenCalledTimes(2));
    expect(saveKpiReview).toHaveBeenCalledWith({ employeeId: 2, period: "2026-12", role: "SUPERVISOR", scores: SCORES });
    expect(saveKpiReview).toHaveBeenCalledWith({ employeeId: 3, period: "2026-12", role: "STAFF", scores: SCORES });
  });

  it("leaves out a person whose month is already confirmed", () => {
    show([LEAD, review(2, { status: "CONFIRMED" })]);
    openCopy();
    fireEvent.click(group("Warehouse Crew").getByLabelText("All Warehouse Crew"));
    expect(screen.getByLabelText<HTMLInputElement>("Crew Two").disabled).toBe(true);
    expect(screen.getByText(/1 selected/).textContent).toContain("75.00");
  });

  it("names who was not saved and keeps only them ticked", async () => {
    saveKpiReview.mockImplementation(({ employeeId }: { employeeId: number }) => (employeeId === 3 ? Promise.reject(new Error("Payroll is approved")) : Promise.resolve({ id: 9 })));
    show([LEAD]);
    openCopy();
    fireEvent.click(group("Warehouse Crew").getByLabelText("All Warehouse Crew"));
    save();
    expect((await screen.findByRole("alert")).textContent).toContain("Crew Three: Payroll is approved");
    expect(screen.getByLabelText<HTMLInputElement>("Crew Two").checked).toBe(false);
    expect(screen.getByLabelText<HTMLInputElement>("Crew Three").checked).toBe(true);
  });
});
