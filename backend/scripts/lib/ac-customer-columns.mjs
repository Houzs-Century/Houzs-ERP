import fs from "node:fs";

/** The AutoCount columns that describe a customer. The tracked cuts hold them empty. */
export const CUSTOMER_COLUMNS = JSON.parse(
  fs.readFileSync(new URL("./ac-customer-columns.json", import.meta.url), "utf8"));

/** Does this cut carry real customers, or is it a tracked one with the columns emptied? */
export const cutHasCustomers = (rows) =>
  rows.some((r) => CUSTOMER_COLUMNS.some((c) => r[c] != null && String(r[c]).trim() !== ""));
