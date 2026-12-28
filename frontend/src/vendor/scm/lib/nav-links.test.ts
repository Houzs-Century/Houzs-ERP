import { describe, expect, it } from "vitest";
import { navDestination, navLinks } from "./nav-links";

const place = (over: Partial<Parameters<typeof navDestination>[0]>) => ({ address: null, postcode: null, city: null, state: null, ...over });

describe("navLinks", () => {
  it("builds Google Maps turn-by-turn and Waze navigate links from an address", () => {
    expect(navLinks(place({ address: "12, Jalan Ampang & Co", postcode: "50450" }))).toEqual({
      google:
        "https://www.google.com/maps/dir/?api=1&destination=12%2C%20Jalan%20Ampang%20%26%20Co%2C%2050450&travelmode=driving&dir_action=navigate",
      waze: "https://waze.com/ul?q=12%2C%20Jalan%20Ampang%20%26%20Co%2C%2050450&navigate=yes",
    });
  });

  it("works with only a postcode", () => {
    expect(navLinks(place({ postcode: "11900" }))?.waze).toBe("https://waze.com/ul?q=11900&navigate=yes");
  });

  it("returns null when there is nothing to navigate to", () => {
    expect(navLinks(place({ address: "   " }))).toBeNull();
    expect(navLinks(place({}))).toBeNull();
  });
});

describe("navDestination names the town, so the same street elsewhere is not picked", () => {
  it("adds the city and state after the postcode (it opened in Batu Caves without them)", () => {
    expect(navDestination(place({ address: "1 JLN SU 26, SERING UKANG", postcode: "68000", city: "Ampang", state: "Selangor" })))
      .toBe("1 JLN SU 26, SERING UKANG, 68000 Ampang, Selangor");
  });

  it("says the town once when the address already carries it", () => {
    expect(navDestination(place({ address: "8 Jalan A, 47500 Subang Jaya, Selangor", postcode: "47500", city: "Subang Jaya", state: "Selangor" })))
      .toBe("8 Jalan A, 47500 Subang Jaya, Selangor");
    expect(navDestination(place({ address: "8 Jalan A", postcode: "50450", city: "Kuala Lumpur", state: "Kuala Lumpur" })))
      .toBe("8 Jalan A, 50450 Kuala Lumpur");
    expect(navDestination(place({ address: "8 Jalan A, 47500, Subang Jaya", state: "Selangor" })))
      .toBe("8 Jalan A, 47500, Subang Jaya, Selangor");
  });

  it("a street named after the city does not stand in for the city", () => {
    expect(navDestination(place({ address: "3 Jalan Ampang Utama", postcode: "68000", city: "Ampang", state: "Selangor" })))
      .toBe("3 Jalan Ampang Utama, 68000 Ampang, Selangor");
  });
});
