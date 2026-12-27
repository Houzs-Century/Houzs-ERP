import fs from "node:fs";

/** The AutoCount columns that describe a customer. The tracked cuts hold them empty. */
export const CUSTOMER_COLUMNS = JSON.parse(
  fs.readFileSync(new URL("./ac-customer-columns.json", import.meta.url), "utf8"));

const NOTES = JSON.parse(fs.readFileSync(new URL("./ac-note-places.json", import.meta.url), "utf8"));
/** The free-text columns a tracked cut keeps only when they write no place and no contact. */
export const NOTE_COLUMNS = NOTES.columns;
export const PLACE = new RegExp(NOTES.pattern, "i");

/** Does this cut carry real customers, or is it a tracked one with the columns emptied? */
export const cutHasCustomers = (rows) =>
  rows.some((r) => CUSTOMER_COLUMNS.some((c) => r[c] != null && String(r[c]).trim() !== ""));
