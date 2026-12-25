/** Free deep links that open the driver's own Google Maps or Waze app on a stop. No API key, no Google call. */
export function navLinks(
  address: string | null,
  postcode: string | null,
): { google: string; waze: string } | null {
  const where = [address?.trim(), postcode?.trim()].filter(Boolean).join(" ");
  if (!where) return null;
  const q = encodeURIComponent(where);
  return {
    google: `https://www.google.com/maps/dir/?api=1&destination=${q}&travelmode=driving&dir_action=navigate`,
    waze: `https://waze.com/ul?q=${q}&navigate=yes`,
  };
}
