import { describe, expect, it } from "vitest";

describe("the mobile shell reaches the Last Mile board", () => {
  it("opens the board for the desktop Last Mile URL instead of the desktop-only page", async () => {
    const { destinationScreen, MOBILE_MENU_GROUPS } = await import("./MobileApp");
    expect(destinationScreen("/scm/fleet-day", "Last Mile Board")).toEqual({ t: "last-mile-board" });
    const logistics = MOBILE_MENU_GROUPS.find((g) => g.group === "Logistics");
    expect(logistics?.items.some((i) => i.to === "/scm/fleet-day")).toBe(true);
  });
});
