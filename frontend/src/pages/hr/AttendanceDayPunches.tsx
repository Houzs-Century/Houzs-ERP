import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { DateField } from "../../vendor/scm/components/DateField";
import { Tag } from "./HrTablePage";
import { avatarColor, initials } from "./hrAvatar";
import { leaveTypeLabel, workClock } from "../../vendor/shared/hr-attendance";
import { clockPairs, outStateOf, punchPlace } from "./attendanceToday";
import { HR, useAttendance, type AttendanceDay, type PunchSide } from "./hrApi";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
const th = "sticky top-0 z-10 border-b border-border-subtle bg-surface-2 px-3 py-1.5 text-left text-[10px] font-bold uppercase tracking-wide text-ink-muted";
const td = "border-b border-border-subtle px-3 py-1.5 align-middle";
const hm = (min: number) => `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, "0")}m`;

function PunchPhoto({ attendanceId, which, pair, label }: { attendanceId: number; which: "in" | "out"; pair: number; label: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    api
      .fetchBlobUrl(`${HR}/attendance/${attendanceId}/photo?which=${which}&pair=${pair}`, "image/jpeg")
      .then((u) => {
        made = u;
        if (live) setUrl(u);
        else URL.revokeObjectURL(u);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [attendanceId, which, pair]);
  if (failed) return <span className="text-[10px] text-err">Photo failed</span>;
  if (!url) return <span className="inline-block h-9 w-9 rounded-md bg-surface-2" aria-label={`${label} loading`} />;
  return (
    <a href={url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title={label}>
      <img src={url} alt={label} className="h-9 w-9 rounded-md border border-border-subtle object-cover" />
    </a>
  );
}

function Side({ day, side, which, pair, name }: { day: AttendanceDay; side: PunchSide; which: "in" | "out"; pair: number; name: string }) {
  const place = punchPlace(side);
  return (
    <span className="flex items-center gap-2">
      {side.hasPhoto ? <PunchPhoto attendanceId={day.id} which={which} pair={pair} label={`${name} clock ${which} ${pair + 1} photo`} /> : <span className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-dashed border-border text-[9px] text-ink-muted">No photo</span>}
      <span className="min-w-0">
        <span className="block font-mono text-[13px] font-semibold text-ink">{side.clock}</span>
        <Tag tone={place.tone}>{place.label}</Tag>
      </span>
    </span>
  );
}

export function AttendanceDayPunches({ date, today, onDate, onFix }: { date: string; today: string; onDate: (iso: string) => void; onFix: ((employeeId: number) => void) | null }) {
  const q = useAttendance(date);
  const rows = q.data?.rows ?? [];
  const punched = rows.filter((r) => r.day?.in).length;
  const noOut = rows.filter((r) => outStateOf(r.day) === "no-clock-out").length;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 border-b border-border-subtle px-3 py-2.5">
        <span className="w-[130px]"><DateField value={date} max={today} onChange={(iso) => iso && onDate(iso)} aria-label="Punch date" /></span>
        {q.data && (
          <span className="text-[11.5px] text-ink-muted">
            <span className="font-semibold text-ink">{punched}</span> of {rows.length} clocked in
            {noOut > 0 && <span className="ml-2 font-semibold text-warning-text">{noOut} with no clock-out</span>}
          </span>
        )}
      </div>
      <div className="thin-scroll min-h-0 flex-1 overflow-auto">
        {q.loading && !q.data && <div className="px-4 py-10 text-center text-[12px] text-ink-muted">Loading…</div>}
        {q.error && <div className="px-4 py-10 text-center text-[12px] text-err">{q.error}</div>}
        {q.data && (
          <table className="w-full border-separate border-spacing-0 text-[12px]">
            <thead>
              <tr>
                <th className={th}>Employee</th>
                <th className={th}>Clock in</th>
                <th className={th}>Clock out</th>
                <th className={cx(th, "text-right")}>Late</th>
                <th className={cx(th, "text-right")}>Overtime</th>
                {onFix && <th className={th} />}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ employee: e, day }) => {
                const out = outStateOf(day);
                const pairs = clockPairs(day);
                const many = pairs.length > 1;
                const pairCls = (i: number) => cx("flex min-h-[40px] items-center gap-2", i > 0 && "mt-1.5");
                return (
                  <tr key={e.id} className="hover:bg-row-hover">
                    <td className={td}>
                      <span className="flex items-center gap-2">
                        <span className={cx("inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold text-white", avatarColor(e.name))}>{initials(e.name)}</span>
                        <span className="min-w-0"><span className="block truncate text-[12px] font-semibold text-ink">{e.name}</span><span className="block font-mono text-[10px] text-accent">{e.empNo}</span></span>
                      </span>
                    </td>
                    <td className={td}>
                      {day && pairs.map((p, i) => (
                        <span key={i} className={pairCls(i)}>
                          {many && <span className="w-3 shrink-0 font-mono text-[10px] font-bold text-ink-muted">{i + 1}</span>}
                          <Side day={day} side={p.in} which="in" pair={i} name={e.name} />
                        </span>
                      ))}
                      {pairs.length === 0 && <span className="text-ink-muted">{day ? leaveTypeLabel(day.status).replace(/_/g, " ").toLowerCase() : "Not in"}</span>}
                      {day?.halfLeave && <span className="block text-[10px] text-ink-muted">{day.halfLeave}</span>}
                    </td>
                    <td className={td}>
                      {day && pairs.map((p, i) => (
                        <span key={i} className={pairCls(i)}>
                          {p.out ? <Side day={day} side={p.out} which="out" pair={i} name={e.name} /> : out === "on-shift" ? <Tag tone="info">On shift</Tag> : null}
                        </span>
                      ))}
                      {out === "no-clock-out" && <span className="mt-1 flex items-center gap-2"><Tag tone="bad">No clock-out</Tag><span className="text-[10.5px] text-ink-muted">half day docked until HR keys the time</span></span>}
                    </td>
                    <td className={cx(td, "text-right font-mono", day && day.lateMin > 0 ? "text-time" : "text-ink-muted")}>{day && day.lateMin > 0 ? `${day.lateMin} min` : "—"}</td>
                    <td className={cx(td, "text-right")}>
                      <span className={cx("block font-mono", day && day.otMin > 0 ? "text-ink" : "text-ink-muted")}>{day && day.otMin > 0 ? hm(day.otMin) : "—"}</span>
                      {day?.in && <span className="block text-[10px] text-ink-muted">counts from {workClock(day.shiftEndMin)}</span>}
                    </td>
                    {onFix && <td className={cx(td, "text-right")}><button type="button" onClick={() => onFix(e.id)} className="rounded-md border border-border px-2 py-0.5 text-[11px] font-semibold text-ink-secondary hover:bg-surface-2">Edit</button></td>}
                  </tr>
                );
              })}
              {rows.length === 0 && <tr><td className="px-4 py-10 text-center text-[12px] text-ink-muted">No employees.</td></tr>}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
