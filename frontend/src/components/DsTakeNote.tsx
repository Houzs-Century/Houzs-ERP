import { Link } from "react-router-dom";
import { dsPath, isDsBatch, useDsLookup } from "../vendor/scm/lib/dead-stock-queries";

/** "Take 2990-DS014 at rack L16.2, KL WAREHOUSE" under a line whose stock is a
 *  DS piece (owner 2026-12-15). Renders nothing for any other batch. */
export function DsTakeNote({ batch, plain = false }: { batch: string | null | undefined; plain?: boolean }) {
  return isDsBatch(batch) ? <DsTake ds={batch as string} plain={plain} /> : null;
}

function DsTake({ ds, plain }: { ds: string; plain: boolean }) {
  const q = useDsLookup([ds]);
  const hit = q.data?.[ds];
  return (
    <span data-testid="ds-take-note" className="whitespace-normal text-[10px] font-semibold leading-tight text-ink-secondary">
      Take {plain ? <b>{ds}</b> : <Link to={dsPath(ds)} className="font-docno text-accent-ink">{ds}</Link>}
      {hit?.rackLabel ? ` at rack ${hit.rackLabel}` : ""}{hit?.warehouseCode ? `, ${hit.warehouseCode}` : ""}
    </span>
  );
}
