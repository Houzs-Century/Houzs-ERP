import { lazy } from "react";
import { LazySlot } from "./LazySlot";

const Body = lazy(() => import("./DsTakeNoteBody"));
const DS_BATCH = /(?:^|-)DS(\d{3,})$/i;

/** "Take 2990-DS014 at rack L16.2, KL WAREHOUSE" under a line whose stock is a
 *  DS piece (owner 2026-12-15). Renders nothing for any other batch; the DS
 *  code loads only when a DS batch shows up. */
export function DsTakeNote({ batch, plain = false }: { batch: string | null | undefined; plain?: boolean }) {
  const ds = (batch ?? "").trim();
  if (!DS_BATCH.test(ds)) return null;
  return <LazySlot resetKey={ds} fallback={null}><Body ds={ds} plain={plain} /></LazySlot>;
}
