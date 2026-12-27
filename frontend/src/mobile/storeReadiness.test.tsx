import { afterEach, describe, expect, it, vi } from "vitest";
import { phoneOnlyInApp } from "./phoneOnlyInApp";
import { NAV_TABS } from "../components/Sidebar";
import { menuOpenToRole, openToRole, REVIEW_ROLE } from "./reviewAccount";
import { menuForJob, staffPageGroups, withStaffPages } from "./staffPages";

const app = (native: boolean) => vi.stubGlobal("Capacitor", { isNativePlatform: () => native });
afterEach(() => vi.unstubAllGlobals());

describe("a wide screen inside the phone app", () => {
  const driver = { position_policy: { is_fleet: 1 } };

  it("keeps the phone layout for a driver or helper", () => {
    app(true);
    expect(phoneOnlyInApp(driver)).toBe(true);
    expect(phoneOnlyInApp({ position_policy: { is_fleet: true } })).toBe(true);
  });

  it("leaves everybody else, and every browser, as before", () => {
    app(true);
    expect(phoneOnlyInApp({ position_policy: { is_fleet: 0 } })).toBe(false);
    expect(phoneOnlyInApp({ position_policy: null })).toBe(false);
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

  it("adds no refused page from the computer menu or the overviews", () => {
    const own = [{ group: "Logistics", items: [{ to: "/scm/delivery-planning-driver", label: "Last Mile Delivery (Driver)" }] }];
    const built = menuForJob(withStaffPages(own, staffPageGroups(NAV_TABS, own[0].items)), { onTheRoad: true });
    const paths = (groups: typeof built) => groups.flatMap((g) => g.items.map((it) => it.to));
    expect(paths(built)).toContain("/overview");
    expect(paths(built).length).toBeGreaterThan(20);

    const shown = menuOpenToRole(REVIEW_ROLE, built);
    expect(paths(shown)).toContain("/scm/delivery-planning-driver");
    expect(paths(shown).filter((to) => !openToRole(REVIEW_ROLE, to))).toEqual([]);
    expect(paths(shown)).not.toContain("/overview");
    expect(paths(shown)).not.toContain("/assr?view=metrics");
    expect(shown.every((g) => g.items.length > 0)).toBe(true);
    expect(menuOpenToRole("Driver", built)).toEqual(built);
  });
});
