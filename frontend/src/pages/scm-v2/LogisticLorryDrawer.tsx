import { useMemo, useState } from "react";
import { fmtDate, fmtSen } from "../../../../shared/src/vendor/shared/format";
import { ResizableDrawer } from "../../components/ResizableDrawer";
import { Th, Td } from "../../components/scm-v2/OverviewKit";
import { FigureTable, type Figure } from "../../components/scm-v2/FigureTable";
import { useSmallViewport } from "../../hooks/useSmallViewport";

export type LorryWorkRow = { key: string; date: string; type: string; ref: string; customer: string; region: string; amountSen: number; onOpen: (() => void) | null };

/** Newest day first; inside a day, deliveries before the rest. */
export function workByDay(rows: readonly LorryWorkRow[]): Array<{ date: string; rows: LorryWorkRow[] }> {
  const days = new Map<string, LorryWorkRow[]>();
  for (const r of rows) days.set(r.date, [...(days.get(r.date) ?? []), r]);
  return [...days.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, list]) => ({ date, rows: [...list].sort((a, b) => Number(b.type === "Delivery") - Number(a.type === "Delivery") || a.type.localeCompare(b.type)) }));
}

const dayWords = (d: { date: string; rows: LorryWorkRow[] }, showMoney: boolean) => [fmtDate(d.date), `${d.rows.length} ${d.rows.length === 1 ? "job" : "jobs"}`, ...(showMoney ? [fmtSen(d.rows.reduce((a, r) => a + r.amountSen, 0))] : [])].join(" · ");
const PHONE_FIGURES: Array<Figure<LorryWorkRow>> = [
  { k: "customer", label: "Customer", phone: "name", cell: (r) => (r.customer === "—" ? r.type : r.customer) },
  { k: "amount", label: "Amount", phone: "main", cell: (r) => (r.amountSen ? fmtSen(r.amountSen) : "") },
  { k: "type", label: "Job", phone: "line", cell: (r) => r.type, say: (r) => (r.customer === "—" ? null : r.type) },
  { k: "ref", label: "Number", phone: "line", cell: (r) => r.ref, say: (r) => (r.ref === "—" ? null : r.ref) },
  { k: "region", label: "Region", phone: "line", cell: (r) => r.region, say: (r) => (r.region === "—" ? null : r.region) },
];

export function LogisticLorryDrawer({ plate, subtitle, rows, onClose, showMoney }: { showMoney: boolean; plate: string; subtitle: string; rows: LorryWorkRow[]; onClose: () => void }) {
  const small = useSmallViewport();
  const [type, setType] = useState("");
  const [q, setQ] = useState("");
  const types = useMemo(() => [...new Set(rows.map((r) => r.type))].sort(), [rows]);
  const s = q.trim().toLowerCase();
  const shown = rows.filter((r) => (!type || r.type === type) && (!s || `${r.ref} ${r.customer} ${r.region} ${r.date}`.toLowerCase().includes(s)));
  const days = workByDay(shown);
  return (
    <ResizableDrawer onClose={onClose} title={`${plate} · every job`} subtitle={`${subtitle} · ${shown.length} of ${rows.length} jobs`} storageKey="overview-drill-width" defaultWidth={820} ariaLabel={`${plate} jobs`}>
      <div className="p-3">
        <div className="mb-2 flex flex-wrap gap-2">
          <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Job type" className="min-h-[40px] rounded-md border border-border bg-surface px-2 text-[12.5px] text-ink">
            <option value="">All job types</option>
            {types.map((t) => <option key={t} value={t}>{t} · {rows.filter((r) => r.type === t).length}</option>)}
          </select>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search these rows" aria-label="Search these rows" className="min-h-[40px] min-w-0 flex-1 rounded-md border border-border bg-surface px-3 text-[12.5px] text-ink" />
        </div>
        {days.length === 0 && <p className="text-[12.5px] text-ink-muted">No job on this lorry here.</p>}
        {small && days.map((d) => (
          <section key={d.date} className="mb-2">
            <h3 className="bg-surface-2 px-2 py-1.5 text-[12.5px] font-semibold text-ink">{dayWords(d, showMoney)}</h3>
            <FigureTable rows={d.rows} figures={PHONE_FIGURES} rowKey={(r) => r.key} onRow={d.rows.some((r) => r.onOpen) ? (r) => r.onOpen?.() : null} rowAction={null} sort={null} first={50} headless empty="" />
          </section>
        ))}
        {!small && days.length > 0 && <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead><tr><Th left>Job type</Th><Th left>Ref</Th><Th left>Customer</Th><Th left>Region</Th><Th>Amount</Th></tr></thead>
            {days.map((d) => (
              <tbody key={d.date}>
                <tr className="bg-surface-2"><td colSpan={5} className="border-b border-border px-2.5 py-1.5 text-[12px] font-semibold text-ink">{dayWords(d, showMoney)}</td></tr>
                {d.rows.map((r) => (
                  <tr key={r.key} className={r.onOpen ? "cursor-pointer hover:bg-surface-2/50" : ""} onClick={r.onOpen ?? undefined}>
                    <Td left>{r.type}</Td>
                    <Td left className={r.onOpen ? "text-primary" : ""}>{r.ref}</Td>
                    <Td left className="max-w-[220px] truncate">{r.customer}</Td>
                    <Td left>{r.region}</Td>
                    <Td>{r.amountSen ? fmtSen(r.amountSen) : showMoney ? "—" : ""}</Td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>}
      </div>
    </ResizableDrawer>
  );
}
