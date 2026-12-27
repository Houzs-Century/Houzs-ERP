import { afterEach, describe, expect, it, vi } from "vitest";
import { phoneOnlyInApp } from "./phoneOnlyInApp";
import { openToRole, REVIEW_ROLE } from "./reviewAccount";

const app = (native: boolean) => vi.stubGlobal("Capacitor", { isNativePlatform: () => native });
afterEach(() => vi.unstubAllGlobals());

describe("a wide screen inside the phone app", () => {
  const driver = { position_name: "Driver", position_policy: { is_fleet: 1 } };

  it("keeps the phone layout for a driver or helper", () => {
    app(true);
    expect(phoneOnlyInApp(driver)).toBe(true);
    expect(phoneOnlyInApp({ position_name: "Outsource Transporter", position_policy: null })).toBe(true);
    expect(phoneOnlyInApp({ position_name: "Renamed Role", position_policy: { is_fleet: true } })).toBe(true);
  });

  it("leaves everybody else, and every browser, as before", () => {
    app(true);
    expect(phoneOnlyInApp({ position_name: "Sales Executive", position_policy: { is_fleet: 0 } })).toBe(false);
    expect(phoneOnlyInApp(null)).toBe(false);
    app(false);
    expect(phoneOnlyInApp(driver)).toBe(false);
  });
});

describe("the review account's menu", () => {
  it("offers only pages it can open, and takes nothing from anyone else", () => {
    expect(openToRole(REVIEW_ROLE, "/scm/delivery-planning-driver")).toBe(true);
    expect(openToRole(REVIEW_ROLE, "/scm/inventory")).toBe(false);
    expect(openToRole("Driver", "/scm/inventory")).toBe(true);
  });
});
