import { api } from "../../api/client";
import { RowActionsMenu } from "../../components/RowActionsMenu";
import { useDialog } from "../../hooks/useDialog";
import { useQuery } from "../../hooks/useQuery";
import { useToast } from "../../hooks/useToast";
import { shareLinkMenuItems } from "./shareLinks";

type Region = { key: string; label: string };

/** The transporter's calendar links: one row per region the server offers
 *  (Sabah & Sarawak). Unlike a contractor's link, a region's shows every
 *  confirmed event in its states, whoever the contractor is. */
export function RegionShareLinks() {
  const toast = useToast();
  const dialog = useDialog();
  const q = useQuery<{ data: Region[] }>("/api/region-share", () => api.get("/api/region-share"));
  const rows = q.data?.data ?? [];
  if (!rows.length) return null;
  return (
    <div className="mt-4">
      <div className="text-[12px] font-semibold text-ink">Transporter calendar links</div>
      <p className="mb-2 text-[11.5px] text-ink-muted">
        Every confirmed event in the region, whoever the contractor is, with booth number, display floor plan and stock out transfer record.
      </p>
      <ul className="divide-y divide-border-subtle rounded-md border border-border bg-bg/40">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center justify-between gap-3 px-3 py-2">
            <span className="flex-1 text-[13px] font-medium text-ink">{r.label}</span>
            <RowActionsMenu items={shareLinkMenuItems({ kind: "region", row: { id: r.key, name: r.label } }, toast, dialog)} />
          </li>
        ))}
      </ul>
    </div>
  );
}
