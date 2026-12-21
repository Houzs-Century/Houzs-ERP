import type { Dispatch, SetStateAction } from "react";

type FlippableField = "starred" | "unread";

/**
 * Star / unstar / read / unread on an inbox row: the row changes on screen at
 * once, the save runs after, and a failed save puts that row's field back
 * (audit 2026-12-17: the row used to change only after the save and a full
 * list re-read). Only the one field of the one row is touched, so a reload
 * that lands meanwhile is not overwritten. Resolves to whether the save worked.
 */
export async function flipThreadRow<Row extends { id: string } & Record<FlippableField, boolean>>(
  row: Row,
  field: FlippableField,
  value: boolean,
  setRows: Dispatch<SetStateAction<Row[]>>,
  save: () => Promise<boolean>,
): Promise<boolean> {
  const before = row[field];
  const set = (v: boolean) => setRows((rows) => rows.map((r) => (r.id === row.id ? { ...r, [field]: v } : r)));
  set(value);
  let ok = false;
  try {
    ok = await save();
  } catch {
    ok = false;
  }
  if (!ok) set(before);
  return ok;
}
