/** A stored contact value for a public log: its length, spacing and first three digits stay; the rest and every letter is hidden. */
export function maskPhone(value) {
  let seen = 0;
  return String(value ?? "")
    .replace(/\p{L}/gu, "a")
    .replace(/\p{Nd}/gu, (d) => (++seen <= 3 ? d : "x"));
}

/** The digits that stood in front of the Malaysian number before a repair: with the repaired value, enough to put the old digits back. */
export function frontDigits(before, after) {
  const [was, national] = [before.replace(/\D/g, ""), after.replace(/\D/g, "").slice(2)];
  return was.endsWith(national) ? was.slice(0, was.length - national.length) : null;
}
