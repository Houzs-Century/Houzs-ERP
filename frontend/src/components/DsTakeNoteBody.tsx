import { Link } from "react-router-dom";
import { dsPath, useDsLookup } from "../vendor/scm/lib/dead-stock-queries";

/** The note itself, loaded only when a line's batch is a DS number. */
export default function DsTakeNoteBody({ ds, plain }: { ds: string; plain: boolean }) {
  const q = useDsLookup([ds]);
  const hit = q.data?.[ds];
  return (
    <span data-testid="ds-take-note" className="whitespace-normal text-[10px] font-semibold leading-tight text-ink-secondary">
      Take {plain ? <b>{ds}</b> : <Link to={dsPath(ds)} className="font-docno text-accent-ink">{ds}</Link>}
      {hit?.rackLabel ? ` at rack ${hit.rackLabel}` : ""}{hit?.warehouseCode ? `, ${hit.warehouseCode}` : ""}
    </span>
  );
}
