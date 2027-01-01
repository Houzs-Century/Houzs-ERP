import { useState } from "react";
import { api } from "../../api/client";
import { useQuery } from "../../hooks/useQuery";
import { useToast } from "../../hooks/useToast";
import { formatTimestamp } from "../../lib/utils";
import { errText, ghostBtn } from "../pos-admin/posAdminUi";

type Row = { id: string; empNo: string; name: string | null; clockIn: string | null; workDate: string | null; why: string; next: string };
const PATH = "/api/hr/attendance/hr-refused";

export function ClockRecordsHrRefused({ onOpenDay }: { onOpenDay: (date: string) => void }) {
  const q = useQuery<{ rows: Row[] }>(PATH, () => api.get(PATH));
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  if (q.error) return <p role="alert" className="text-[12px] text-err">Could not check which clock records Houzs HR refused. {q.error}</p>;
  const rows = q.data?.rows ?? [];
  if (rows.length === 0) return null;

  const done = async (id: string) => {
    setBusy(true);
    try {
      await api.post(`${PATH}/${id}/done`, {});
      toast.success("Taken off the list");
    } catch (e) {
      toast.error(errText(e, "Could not save this. Please try again."));
    } finally {
      q.reload();
      setBusy(false);
    }
  };

  return (
    <section aria-label="Clock records Houzs HR did not take" className="rounded-xl border border-border bg-surface px-4 py-3 text-[12.5px]">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-[13px] font-bold text-ink">{rows.length} clock record{rows.length === 1 ? "" : "s"} Houzs HR did not take</h3>
          <p className="text-ink-secondary">These hours are not in Houzs HR yet, so pay could miss them.</p>
        </div>
        <button type="button" className={ghostBtn} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"}</button>
      </div>
      {open && <ul className="mt-2 max-h-[40vh] overflow-auto">
        {rows.map((r) => {
          const day = r.workDate;
          return (
            <li key={r.id} className="flex flex-col gap-2 border-t border-border py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="font-semibold text-ink">
                  {r.name ? `${r.empNo} ${r.name}` : `${r.empNo} (not clear whose number this is)`}
                  {r.clockIn && <span className="ml-2 font-normal text-ink-secondary">In {formatTimestamp(r.clockIn)}</span>}
                </div>
                <p className="text-ink-secondary"><span className="text-ink">{r.why}</span> {r.next}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                {day && <button type="button" className={ghostBtn} onClick={() => onOpenDay(day)}>Open that day</button>}
                <button type="button" className={ghostBtn} disabled={busy} onClick={() => void done(r.id)}>Dealt with</button>
              </div>
            </li>
          );
        })}
      </ul>}
    </section>
  );
}
