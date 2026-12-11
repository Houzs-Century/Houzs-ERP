import { RowActionsMenu } from "../../components/RowActionsMenu";
import { useDialog } from "../../hooks/useDialog";
import { useToast } from "../../hooks/useToast";
import { shareLinkMenuItems } from "./shareLinks";

export type ShareRegionRow = { key: string; label: string };

/** The rows of the Transporters section: one per region the server offers,
 *  each with Copy share link / Revoke share link. Unlike a contractor's link,
 *  a region's shows every confirmed event in its states, whoever the
 *  contractor is. */
export function RegionShareLinks({ rows }: { rows: ShareRegionRow[] }) {
  const toast = useToast();
  const dialog = useDialog();
  return (
    <ul className="divide-y divide-border-subtle rounded-md border border-border bg-bg/40">
      {rows.map((r) => (
        <li key={r.key} className="flex items-center justify-between gap-3 px-3 py-2">
          <span className="flex-1 text-[13px] font-medium text-ink">{r.label}</span>
          <RowActionsMenu items={shareLinkMenuItems({ kind: "region", row: { id: r.key, name: r.label } }, toast, dialog)} />
        </li>
      ))}
    </ul>
  );
}
