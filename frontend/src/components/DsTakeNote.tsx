import { lazy } from "react";
import { LazySlot } from "./LazySlot";

const Body = lazy(() => import("./DsTakeNoteBody"));
const DS_BATCH = /(?:^|-)DS(\d{3,})$/i;

/** PURE. The DS numbers a READY line takes: every DS lot it stands on (server ds_pieces, one per piece), else its bound batch. */
export function dsTakeBatches(bindingRef: string | null | undefined, dsPieces: ReadonlyArray<{ dsNo: string }> | null | undefined): string[] {
  const own = [...new Set((dsPieces ?? []).map((p) => p.dsNo.trim()).filter((b) => DS_BATCH.test(b)))];
  if (own.length) return own;
  const ref = (bindingRef ?? "").trim();
  return DS_BATCH.test(ref) ? [ref] : [];
}

/** "Take 2990-DS014 at rack L16.2, KL WAREHOUSE" under a line whose stock is a
 *  DS piece (owner 2026-12-15). Renders nothing for any other batch; the DS
 *  code loads only when a DS batch shows up. */
export function DsTakeNote({ batch, plain = false }: { batch: string | null | undefined; plain?: boolean }) {
  const ds = (batch ?? "").trim();
  if (!DS_BATCH.test(ds)) return null;
  return <LazySlot resetKey={ds} fallback={null}><Body ds={ds} plain={plain} /></LazySlot>;
}
