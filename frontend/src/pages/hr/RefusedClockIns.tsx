import { useState } from "react";
import { api } from "../../api/client";
import { useQuery } from "../../hooks/useQuery";
import { useToast } from "../../hooks/useToast";
import { formatTimestamp } from "../../lib/utils";
import { errText, ghostBtn } from "../pos-admin/posAdminUi";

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
    <section aria-label="Pressed during maintenance" className="rounded-lg border border-border bg-surface px-4 py-3 text-[12px]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-bold text-ink">Pressed during maintenance</h3>
          <p className="text-ink-muted">These clock in or clock out presses were not recorded. Ask each person for the time, then record the day.</p>
        </div>
        <button type="button" className={ghostBtn} disabled={busy} onClick={() => void done()}>All recorded, clear the list</button>
      </div>
      <ul className="mt-2">
        {list.rows.map((r) => (
          <li key={r.id} className="flex justify-between gap-3 border-t border-border py-1.5">
            <span className="text-ink">{r.employee ? `${r.employee.empNo} ${r.employee.name}` : "Not matched to an employee. Ask who pressed at this time."}</span>
            <span className="font-mono text-ink-secondary">{formatTimestamp(r.at)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
