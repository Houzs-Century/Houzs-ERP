import { useState } from "react";
import { Clock } from "lucide-react";
import { api } from "../../api/client";
import { useQuery } from "../../hooks/useQuery";
import { useToast } from "../../hooks/useToast";
import { IconTile, PRIMARY_BUTTON, SheetTitle } from "../../components/PlainSheet";
import { formatTimestamp } from "../../lib/utils";
import { errText } from "../pos-admin/posAdminUi";

type Refused = { rows: { id: string; at: string; employee: { id: number; empNo: string; name: string } | null }[] };
const PATH = "/api/system-upgrade/clock-ins";

/** Who pressed Clock In or Out while the system was closed, for whoever records attendance. Shown only while there are lines left. */
export function RefusedClockIns() {
  const q = useQuery<Refused>(PATH, () => api.get(PATH));
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const list = q.data;
  if (q.error) return <p role="alert" className="text-[12px] text-err">Could not check for clock-ins pressed during maintenance. {q.error}</p>;
  if (!list || list.rows.length === 0) return null;

  const done = async () => {
    setBusy(true);
    try {
      await api.post(`${PATH}/done`, { ids: list.rows.map((r) => r.id) });
      toast.success("List cleared");
      q.reload();
    } catch (e) {
      toast.error(errText(e, "Could not clear the list."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Pressed during maintenance" className="rounded-2xl border border-border bg-surface p-4 sm:p-5">
      <IconTile tone="primary"><Clock size={28} strokeWidth={1.8} /></IconTile>
      <SheetTitle>Pressed during maintenance</SheetTitle>
      <p className="mt-1.5 text-[14px] leading-snug text-ink-secondary">Not recorded. Ask each person for the time, then record the day.</p>
      <ul className="mt-3">
        {list.rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-3 border-t border-border-subtle py-2.5">
            <span className="text-[14px] font-semibold text-ink">{r.employee ? `${r.employee.empNo} ${r.employee.name}` : "Not matched to an employee. Ask who pressed at this time."}</span>
            <span className="text-[13px] tabular-nums text-ink-secondary">{formatTimestamp(r.at)}</span>
          </li>
        ))}
      </ul>
      <button type="button" className={`mt-3 sm:max-w-[360px] ${PRIMARY_BUTTON}`} disabled={busy} onClick={() => void done()}>All recorded, clear the list</button>
    </section>
  );
}
