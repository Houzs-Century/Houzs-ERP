import { repeatsTown } from "../../shared/address-two-lines";

/** What a stop's record says about where it is; null for a part it does not carry. */
export interface NavPlace {
  address: string | null;
  postcode: string | null;
  city: string | null;
  state: string | null;
}

/** "street, postcode city, state", each said once. The town goes along because a
 *  street name alone finds the same street in another town. */
export function navDestination({ address, postcode, city, state }: NavPlace): string {
  const street = (address ?? "").split(",").map((s) => s.trim()).filter((s) => !repeatsTown(s, { postcode, city, state }));
  const town = [postcode?.trim(), city?.trim()].filter(Boolean).join(" ");
  const region = repeatsTown(state, { postcode: null, city, state: null }) ? "" : (state ?? "").trim();
  return [...street, town, region].filter(Boolean).join(", ");
}

/** Free deep links that open the driver's own Google Maps or Waze app on a stop. No API key, no Google call. */
export function navLinks(place: NavPlace): { google: string; waze: string } | null {
  const where = navDestination(place);
  if (!where) return null;
  const q = encodeURIComponent(where);
  return {
    google: `https://www.google.com/maps/dir/?api=1&destination=${q}&travelmode=driving&dir_action=navigate`,
    waze: `https://waze.com/ul?q=${q}&navigate=yes`,
  };
}
