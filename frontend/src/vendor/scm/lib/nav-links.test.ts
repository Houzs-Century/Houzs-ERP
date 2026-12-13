import { describe, expect, it } from "vitest";
import { navLinks } from "./nav-links";

describe("navLinks", () => {
  it("builds Google Maps turn-by-turn and Waze navigate links from an address", () => {
    expect(navLinks("12, Jalan Ampang & Co", "50450")).toEqual({
      google:
        "https://www.google.com/maps/dir/?api=1&destination=12%2C%20Jalan%20Ampang%20%26%20Co%2050450&travelmode=driving&dir_action=navigate",
      waze: "https://waze.com/ul?q=12%2C%20Jalan%20Ampang%20%26%20Co%2050450&navigate=yes",
    });
  });

  it("works with only a postcode", () => {
    expect(navLinks(null, "11900")?.waze).toBe("https://waze.com/ul?q=11900&navigate=yes");
  });

  it("returns null when there is nothing to navigate to", () => {
    expect(navLinks("   ", null)).toBeNull();
    expect(navLinks(null, null)).toBeNull();
  });
});
