/** A row with the named columns read as numbers. An exact (numeric) column reaches the Worker as text; null and
 *  a value that is not a number are left as they are. */
export function exactMoneyRow<T extends Record<string, unknown> | null | undefined>(row: T, columns: readonly string[]): T {
  if (row == null) return row;
  const out: Record<string, unknown> = { ...row };
  for (const column of columns) {
    const value = out[column];
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) out[column] = Number(value);
  }
  return out as T;
}
