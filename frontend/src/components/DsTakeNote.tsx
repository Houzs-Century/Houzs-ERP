import { lazy } from "react";
import { LazySlot } from "./LazySlot";

const Body = lazy(() => import("./DsTakeNoteBody"));
const DS_BATCH = /(?:^|-)DS(\d{3,})$/i;

/** PURE. The DS numbers a READY line takes: the DS lots its stock sits on (one per piece), else its bound batch. */
export function dsTakeBatches(bindingRef: string | null | undefined, ready: ReadonlyArray<{ po: string | null }> | null | undefined): string[] {
  const fromLots = [...new Set((ready ?? []).map((r) => (r.po ?? "").trim()).filter((b) => DS_BATCH.test(b)))];
  if (fromLots.length) return fromLots;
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
