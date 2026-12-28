import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_PAY_RULES } from "../../vendor/shared/hr-pay-rules";

const h = vi.hoisted(() => ({ rules: {} as Record<string, unknown>, reload: vi.fn() }));
vi.mock("./hrApi", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  usePayRules: () => ({ data: null, error: null, loading: false, reload: h.reload, ...h.rules }),
  useEmployees: () => ({ data: { canManage: true } }),
}));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
import { Explainer, PayRulesTab } from "./PayRulesTab";

beforeEach(() => { h.rules = {}; h.reload.mockReset(); });
afterEach(cleanup);

it("rules that did not load are neither shown as the built-in ones nor open to a change", () => {
  h.rules = { error: "The server did not answer." };
  render(<PayRulesTab />);
  expect(screen.queryByRole("button", { name: "Schedule a change" })).toBeNull();
  expect(screen.getByText(/could not be loaded, so nothing can be changed/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(h.reload).toHaveBeenCalled();
});

it("while the rules are on their way there is nothing to change yet", () => {
  render(<PayRulesTab />);
  expect(screen.queryByRole("button", { name: "Schedule a change" })).toBeNull();
});

it("a change starts from the rules in force", () => {
  h.rules = { data: { today: "2026-12-25", effectiveToday: { ...DEFAULT_PAY_RULES, lateGraceMin: 7 }, versions: [] } };
  render(<PayRulesTab />);
  fireEvent.click(screen.getByRole("button", { name: "Schedule a change" }));
  expect(screen.getByDisplayValue("7")).toBeTruthy();
});

it("a public holiday has three bands to fill in, and the rules in force read back all three", () => {
  h.rules = { data: { today: "2026-12-25", effectiveToday: DEFAULT_PAY_RULES, versions: [] } };
  render(<PayRulesTab />);
  fireEvent.click(screen.getByRole("button", { name: "Schedule a change" }));
  expect(screen.getAllByText("then up to ... hours")).toHaveLength(2);
  cleanup();
  const { container } = render(<Explainer r={{ ...DEFAULT_PAY_RULES, sundayOtTier1Multiplier: 0.5, sundayOtTier2Multiplier: 1, holidayOtTier1Hours: 4, holidayOtTier1Multiplier: 1, holidayOtTier2Hours: 8, holidayOtTier2Multiplier: 1.5, holidayOtMultiplier: 2 }} />);
  expect(container.textContent).toContain("first 4h x0.5, 4 to 8h x1, past 8h x2");
  expect(container.textContent).toContain("first 4h x1, 4 to 8h x1.5, past 8h x2");
});
