import { useState } from "react";
import { api } from "../../api/client";
import { useDialog } from "../../hooks/useDialog";
import { useToast } from "../../hooks/useToast";
import { formatCurrency, formatDate } from "../../lib/utils";
import { fmtSen } from "../../../../shared/src/vendor/shared/format";
import { DateField } from "../../vendor/scm/components/DateField";
import { DEFAULT_PAY_RULES, hhmmToMin, minToHhmm, normalizePayRules, payRulesProblem, restDayOtUnits, type PayRulesConfig } from "../../vendor/shared/hr-pay-rules";
import { Empty, Field, Toggle, errText, ghostBtn, inputCls, primaryBtn } from "../pos-admin/posAdminUi";
import { HrPageHeader, hrPrimaryBtn } from "./HrPageHeader";
import { HR, useEmployees, usePayRules } from "./hrApi";
import { todayMyt } from "../../vendor/scm/lib/dates";

type Draft = Record<string, string>;

const draftOf = (c: PayRulesConfig): Draft => ({
  effectiveFrom: "",
  dayRateDivisorMode: c.dayRateDivisorMode,
  hourRateDivisorMode: c.hourRateDivisorMode,
  shiftStart: minToHhmm(c.shiftStartMin),
  shiftEnd: minToHhmm(c.shiftEndMin),
  lunchMin: String(c.lunchMin),
  lateGraceMin: String(c.lateGraceMin),
  lateBlockMin: String(c.lateBlockMin),
  otBlockMin: String(c.otBlockMin),
  rateHoursPerDay: String(c.rateHoursPerDay),
  sundayOtTier1Hours: String(c.sundayOtTier1Hours),
  sundayOtTier1Multiplier: String(c.sundayOtTier1Multiplier),
  sundayOtTier2Hours: String(c.sundayOtTier2Hours),
  sundayOtTier2Multiplier: String(c.sundayOtTier2Multiplier),
  sundayOtMultiplier: String(c.sundayOtMultiplier),
  holidayOtTier1Hours: String(c.holidayOtTier1Hours),
  holidayOtTier1Multiplier: String(c.holidayOtTier1Multiplier),
  holidayOtTier2Hours: String(c.holidayOtTier2Hours),
  holidayOtTier2Multiplier: String(c.holidayOtTier2Multiplier),
  holidayOtMultiplier: String(c.holidayOtMultiplier),
  restDayOtNeedsApproval: c.restDayOtNeedsApproval ? "true" : "false",
  absenceGraceWorkingDays: String(c.absenceGraceWorkingDays),
  variablePayCutoffDay: String(c.variablePayCutoffDay),
  brokenPunchCreditsFullDay: c.brokenPunchCreditsFullDay ? "true" : "false",
  epfEmployeePct: String(c.epfEmployeePct),
  epfEmployerPct: String(c.epfEmployerPct),
  epfEmployerHighPct: String(c.epfEmployerHighPct),
  epfEmployer60Pct: String(c.epfEmployer60Pct),
  socsoEmployeePct: String(c.socsoEmployeePct),
  socsoEmployerPct: String(c.socsoEmployerPct),
  socsoEmployer60Pct: String(c.socsoEmployer60Pct),
  skbbkEmployeePct: String(c.skbbkEmployeePct),
  eisEmployeePct: String(c.eisEmployeePct),
  eisEmployerPct: String(c.eisEmployerPct),
  socsoWageCeiling: (c.socsoWageCeilingSen / 100).toFixed(2),
  note: "",
});

const rulesOf = (d: Draft): PayRulesConfig =>
  normalizePayRules({
    dayRateDivisorMode: d.dayRateDivisorMode,
    hourRateDivisorMode: d.hourRateDivisorMode,
    shiftStartMin: hhmmToMin(d.shiftStart) ?? Number.NaN,
    shiftEndMin: hhmmToMin(d.shiftEnd) ?? Number.NaN,
    lunchMin: d.lunchMin,
    lateGraceMin: d.lateGraceMin,
    lateBlockMin: d.lateBlockMin,
    otBlockMin: d.otBlockMin,
    rateHoursPerDay: d.rateHoursPerDay,
    sundayOtTier1Hours: d.sundayOtTier1Hours,
    sundayOtTier1Multiplier: d.sundayOtTier1Multiplier,
    sundayOtTier2Hours: d.sundayOtTier2Hours,
    sundayOtTier2Multiplier: d.sundayOtTier2Multiplier,
    sundayOtMultiplier: d.sundayOtMultiplier,
    holidayOtTier1Hours: d.holidayOtTier1Hours,
    holidayOtTier1Multiplier: d.holidayOtTier1Multiplier,
    holidayOtTier2Hours: d.holidayOtTier2Hours,
    holidayOtTier2Multiplier: d.holidayOtTier2Multiplier,
    holidayOtMultiplier: d.holidayOtMultiplier,
    restDayOtNeedsApproval: d.restDayOtNeedsApproval === "true",
    absenceGraceWorkingDays: d.absenceGraceWorkingDays,
    variablePayCutoffDay: d.variablePayCutoffDay,
    brokenPunchCreditsFullDay: d.brokenPunchCreditsFullDay !== "false",
    epfEmployeePct: d.epfEmployeePct,
    epfEmployerPct: d.epfEmployerPct,
    epfEmployerHighPct: d.epfEmployerHighPct,
    epfEmployer60Pct: d.epfEmployer60Pct,
    socsoEmployeePct: d.socsoEmployeePct,
    socsoEmployerPct: d.socsoEmployerPct,
    socsoEmployer60Pct: d.socsoEmployer60Pct,
    skbbkEmployeePct: d.skbbkEmployeePct,
    eisEmployeePct: d.eisEmployeePct,
    eisEmployerPct: d.eisEmployerPct,
    socsoWageCeilingSen: Math.round(Number(d.socsoWageCeiling) * 100),
  });

const dayLabel = (r: PayRulesConfig) => (r.dayRateDivisorMode === "calendarDays" ? "calendar days (28 to 31)" : r.dayRateDivisorMode === "workingDays" ? "the month's working days" : "26 (Days / month)");
const hourLabel = (r: PayRulesConfig) =>
  r.hourRateDivisorMode === "fixed" ? `${r.rateHoursPerDay} (fixed)` : r.hourRateDivisorMode === "hoursOnly" ? "the employee's hours" : `(hours + ${r.lunchMin / 60}h lunch)`;
const rm = (v: number) => formatCurrency(v);

function restDayBandsText(r: PayRulesConfig, kind: "SUNDAY" | "HOLIDAY"): string {
  const bands = kind === "SUNDAY" ? [[r.sundayOtTier1Hours, r.sundayOtTier1Multiplier], [r.sundayOtTier2Hours, r.sundayOtTier2Multiplier]] : [[r.holidayOtTier1Hours, r.holidayOtTier1Multiplier], [r.holidayOtTier2Hours, r.holidayOtTier2Multiplier]];
  const top = kind === "SUNDAY" ? r.sundayOtMultiplier : r.holidayOtMultiplier;
  const parts: string[] = [];
  let from = 0;
  for (const [upTo, x] of bands) {
    if (upTo <= from) continue;
    parts.push(from === 0 ? `first ${upTo}h x${x}` : `${from} to ${upTo}h x${x}`);
    from = upTo;
  }
  parts.push(from === 0 ? `every hour x${top}` : `past ${from}h x${top}`);
  return parts.join(", ");
}

export function Explainer({ r }: { r: PayRulesConfig }) {
  const S = 2050;
  const today = todayMyt();
  const year = Number(today.slice(0, 4));
  const month0 = Number(today.slice(5, 7)) - 1;
  const calDays = new Date(year, month0 + 1, 0).getDate();
  let monSat = 0;
  for (let i = 1; i <= calDays; i++) if (new Date(year, month0, i).getDay() !== 0) monSat++;
  const dayDiv = r.dayRateDivisorMode === "calendarDays" ? calDays : r.dayRateDivisorMode === "workingDays" ? monSat : 26;
  const dayRate = S / dayDiv;
  const hourDiv = r.hourRateDivisorMode === "fixed" ? r.rateHoursPerDay : r.hourRateDivisorMode === "hoursOnly" ? 9 : 9 + r.lunchMin / 60;
  const hourRate = Math.round((dayRate / Math.max(1, hourDiv)) * 100) / 100;
  const lateIn = Number.isFinite(r.shiftStartMin) ? minToHhmm(r.shiftStartMin + r.lateGraceMin + 1) : "--";
  return (
    <div className="rounded-md border border-border bg-bg/50 p-3 text-[11px] leading-relaxed text-ink-secondary">
      <p className="mb-1 font-semibold text-ink">What these settings mean (example: RM2,050 salary, 9h day)</p>
      <p>
        <b>Day rate</b> = 2,050 / {dayDiv} = <b>{rm(dayRate)} a day</b>. Each confirmed absent day deducts this, confirmed after {r.absenceGraceWorkingDays} working day
        {r.absenceGraceWorkingDays === 1 ? "" : "s"}; filling in the hours removes it.
      </p>
      <p className="mt-1">
        <b>Hour rate</b> = {rm(dayRate)} / {hourDiv} = <b>{rm(hourRate)} an hour</b>. It prices lateness, short hours and the OT base.
      </p>
      <p className="mt-1">
        <b>Lateness</b>: in at {lateIn} (1 min past the {r.lateGraceMin}-min grace) is charged {r.lateBlockMin} min = <b>-{rm((r.lateBlockMin / 60) * hourRate)}</b>. Same-day OT
        covers the gap first.
      </p>
      <p className="mt-1">
        <b>Overtime</b> after {Number.isFinite(r.shiftEndMin) ? minToHhmm(r.shiftEndMin) : "--"}, in whole {r.otBlockMin}-min blocks: weekday x1.5 = <b>{rm(hourRate * 1.5)}/h</b>. Every
        hour of a Sunday or public holiday is overtime: Sunday {restDayBandsText(r, "SUNDAY")} (6h = <b>{rm(hourRate * restDayOtUnits(6, "SUNDAY", r))}</b>), public holiday{" "}
        {restDayBandsText(r, "HOLIDAY")} (9h = <b>{rm(hourRate * restDayOtUnits(9, "HOLIDAY", r))}</b>).{" "}
        {r.restDayOtNeedsApproval ? "Every overtime hour pays only once a supervisor confirms it." : "Sunday and holiday hours pay without a confirm."}
      </p>
      <p className="mt-1 text-ink-muted">Each employee's own salary, Days / month, Hours / day and weekday OT multiplier come from Employee Master.</p>
    </div>
  );
}

function Summary({ r }: { r: PayRulesConfig }) {
  const box = (title: string, body: React.ReactNode) => (
    <div>
      <p className="mb-1 font-semibold text-ink">{title}</p>
      <p>{body}</p>
    </div>
  );
  const standard = (r.shiftEndMin - r.shiftStartMin - r.lunchMin) / 60;
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-4 text-[11.5px] leading-relaxed text-ink-secondary md:grid-cols-2 lg:grid-cols-3">
      {box("Daily & hourly rate", <>Daily = salary / {dayLabel(r)}. Hourly = daily / {hourLabel(r)}. Absence uses the daily rate; lateness and OT use the hourly rate.</>)}
      {box(
        "Shift & working hours",
        <>
          Shift {minToHhmm(r.shiftStartMin)} to {minToHhmm(r.shiftEndMin)}, {r.lunchMin} min unpaid lunch = <b>{standard.toFixed(1)}h standard day</b>. Working days Mon to Sat, excluding
          public holidays.
        </>,
      )}
      {box("Lateness", <>Up to {r.lateGraceMin} min forgiven. Beyond that, lateness rounds up in {r.lateBlockMin}-min blocks at the hourly rate; same-day OT offsets it first.</>)}
      {box(
        "Overtime",
        <>
          After {minToHhmm(r.shiftEndMin)} only, whole {r.otBlockMin}-min blocks. Weekday x the employee's multiplier; <b>Sunday {restDayBandsText(r, "SUNDAY")}</b> and{" "}
          <b>public holiday {restDayBandsText(r, "HOLIDAY")}</b>, on every hour of the day. {r.restDayOtNeedsApproval ? "All overtime needs a supervisor's confirm." : "Weekday overtime needs a supervisor's confirm."}
        </>,
      )}
      {box(
        "Absence & forgotten punch",
        <>
          An absent working day = - day rate, confirmed after {r.absenceGraceWorkingDays} working days. Tapped in and out at knock-off:{" "}
          {r.brokenPunchCreditsFullDay ? "counted as a normal day" : "counted as absent"}.
        </>,
      )}
      {box(
        "Statutory",
        <>
          Worked out on the KWSP and PERKESO wage bands of the month's pay: EPF {r.epfEmployeePct}% / {r.epfEmployerPct}% ({r.epfEmployerHighPct}% above RM 5,000), SOCSO{" "}
          {r.socsoEmployeePct}% / {r.socsoEmployerPct}%, EIS {r.eisEmployeePct}% / {r.eisEmployerPct}% (employee / employer), SKBBK {r.skbbkEmployeePct}% (employee only). SOCSO, SKBBK and EIS
          stop at {fmtSen(r.socsoWageCeilingSen)}. For employees with the switch on. From the month after a Malaysian turns 60 (read from the IC number) they pay SKBBK only; the employer pays EPF{" "}
          {r.epfEmployer60Pct}% and SOCSO {r.socsoEmployer60Pct}%.
        </>,
      )}
    </div>
  );
}

export function PayRulesTab() {
  const toast = useToast();
  const dialog = useDialog();
  const rules = usePayRules();
  const canManage = useEmployees().data?.canManage ?? false;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const today = rules.data?.today ?? "";
  const inForce = rules.data ? rules.data.effectiveToday : null;
  const versions = rules.data?.versions ?? [];
  const field = (k: string, v: string) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const draftRules = draft ? rulesOf(draft) : null;
  const timesOk = !!draft && hhmmToMin(draft.shiftStart) != null && hhmmToMin(draft.shiftEnd) != null;
  const problem = !draft
    ? null
    : !/^\d{4}-\d{2}-\d{2}$/.test(draft.effectiveFrom)
      ? "Pick the date the change takes effect."
      : !timesOk
        ? "Shift times are HH:MM, e.g. 08:00."
        : payRulesProblem(draftRules as PayRulesConfig);

  async function save() {
    if (!draft || problem || !draftRules) return;
    setSaving(true);
    try {
      await api.post(`${HR}/pay-rules`, { effectiveFrom: draft.effectiveFrom, note: draft.note, rules: draftRules });
      toast.success(`Pay rules scheduled from ${formatDate(draft.effectiveFrom)}`);
      setDraft(null);
      rules.reload();
    } catch (e) {
      toast.error(errText(e, "Could not save the pay rules."));
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: number, from: string) {
    const ok = await dialog.confirm({
      title: `Remove the change from ${formatDate(from)}?`,
      message: "It has not started yet. The rules before it carry on past that date.",
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.del(`${HR}/pay-rules/${id}`);
      toast.success("Scheduled change removed");
      rules.reload();
    } catch (e) {
      toast.error(errText(e, "Could not remove the change."));
    }
  }

  const num = (k: string, label: string) => (
    <Field key={k} label={label}>
      <input className={inputCls} value={draft?.[k] ?? ""} onChange={(e) => field(k, e.target.value)} inputMode="decimal" />
    </Field>
  );

  return (
    <>
      <HrPageHeader
        title="Pay Rules"
        subtitle="Shift, lateness, overtime and statutory rates; a change is scheduled from a date"
        actions={canManage && inForce && !draft ? <button type="button" className={hrPrimaryBtn} onClick={() => setDraft(draftOf(inForce))}>Schedule a change</button> : undefined}
      />
      <div className="thin-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-6 py-4">
      {rules.error && <div className="rounded-xl border border-err/40 bg-err-bg p-3 text-[12px] text-err">{rules.error}</div>}
      <div className="rounded-xl border border-border bg-surface p-4">
        <p className="mb-3 text-[10.5px] font-bold uppercase tracking-brand text-ink-muted">In force today{today ? `, ${formatDate(today)}` : ""}</p>
        {inForce ? <Summary r={inForce} /> : rules.error ? (
          <p className="text-[13px] text-ink-secondary">
            The rules in force could not be loaded, so nothing can be changed here yet.{" "}
            <button type="button" className="min-h-[40px] font-semibold text-primary underline sm:min-h-0" onClick={rules.reload}>Try again</button>
          </p>
        ) : <p className="text-[13px] text-ink-secondary">Loading…</p>}
        <p className="mt-3 border-t border-border-subtle pt-2 text-[11px] text-ink-secondary">
          <b className="text-ink">Where to adjust</b>: per employee (salary with its effective date, Days / month, Hours / day, OT multiplier, statutory switches) in Employee Master;
          public holidays in Public Holidays; everything else by scheduling a change below. A change takes effect ON its date.
        </p>
      </div>

      <div className="rounded-xl border border-border bg-surface p-4">
        <p className="mb-2 text-[10.5px] font-bold uppercase tracking-brand text-ink-muted">Scheduled changes</p>
        {rules.data && versions.length === 0 && !draft && <Empty>No changes scheduled. The built-in defaults above apply.</Empty>}
        {versions.length > 0 && (
          <ul className="mt-2 space-y-1">
            {versions.map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-2 rounded bg-bg/50 px-2 py-1 text-[11px]">
                <span>
                  <b>From {formatDate(v.effectiveFrom)}</b>: day / {v.rules.dayRateDivisorMode === "fixed26" ? "26" : v.rules.dayRateDivisorMode === "calendarDays" ? "calendar" : "working days"},
                  hour / {v.rules.hourRateDivisorMode === "fixed" ? v.rules.rateHoursPerDay : v.rules.hourRateDivisorMode === "hoursOnly" ? "hours" : "hours + lunch"}, Sun{" "}
                  {restDayBandsText(v.rules, "SUNDAY")}, PH {restDayBandsText(v.rules, "HOLIDAY")}, grace {v.rules.lateGraceMin}m, lunch {v.rules.lunchMin}m, {minToHhmm(v.rules.shiftStartMin)} to{" "}
                  {minToHhmm(v.rules.shiftEndMin)}
                  {v.note ? <span className="text-ink-muted">, {v.note}</span> : null}
                  {v.effectiveFrom > today && <span className="ml-1 text-accent">(starts later)</span>}
                </span>
                {canManage && v.effectiveFrom > today && (
                  <button type="button" className={ghostBtn} onClick={() => void remove(v.id, v.effectiveFrom)}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        {draft && draftRules && (
          <div className="mt-3 grid gap-3 rounded-md border border-border p-3 xl:grid-cols-[1fr_340px]">
            <div className="space-y-3">
              <Field label="Effective from" className="max-w-[220px]">
                <DateField fullWidth value={draft.effectiveFrom} onChange={(iso) => field("effectiveFrom", iso)} aria-label="Effective from" />
              </Field>
              <div>
                <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-accent">1 · Day and hour rate</p>
                <div className="grid grid-cols-3 gap-2 max-md:grid-cols-1">
                  <Field label="Day rate = salary / ...">
                    <select className={inputCls} value={draft.dayRateDivisorMode} onChange={(e) => field("dayRateDivisorMode", e.target.value)}>
                      <option value="fixed26">26: Days / month (fixed)</option>
                      <option value="calendarDays">Calendar days (28 to 31)</option>
                      <option value="workingDays">Actual working days of the month</option>
                    </select>
                  </Field>
                  <Field label="Hour rate = day rate / ...">
                    <select className={inputCls} value={draft.hourRateDivisorMode} onChange={(e) => field("hourRateDivisorMode", e.target.value)}>
                      <option value="hoursPlusLunch">Hours + lunch (9 + 1 = 10)</option>
                      <option value="hoursOnly">Hours only (9)</option>
                      <option value="fixed">Fixed number (next box)</option>
                    </select>
                  </Field>
                  {num("rateHoursPerDay", "Fixed / fallback divisor")}
                </div>
              </div>
              <div>
                <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-accent">2 · Shift and lateness</p>
                <div className="grid grid-cols-5 gap-2 max-md:grid-cols-2 max-sm:grid-cols-1">
                  <Field label="Shift start">
                    <input className={inputCls} value={draft.shiftStart} onChange={(e) => field("shiftStart", e.target.value)} placeholder="08:00" />
                  </Field>
                  <Field label="Shift end">
                    <input className={inputCls} value={draft.shiftEnd} onChange={(e) => field("shiftEnd", e.target.value)} placeholder="18:00" />
                  </Field>
                  {num("lunchMin", "Lunch (min)")}
                  {num("lateGraceMin", "Late grace (min)")}
                  {num("lateBlockMin", "Late block (min)")}
                </div>
              </div>
              <div>
                <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-accent">3 · Overtime and absence</p>
                <div className="grid grid-cols-4 gap-2 max-md:grid-cols-2 max-sm:grid-cols-1">
                  {num("otBlockMin", "OT block (min)")}
                  {num("absenceGraceWorkingDays", "Absence grace (working days)")}
                  {num("variablePayCutoffDay", "Pay cycle ends on day (0 = month end)")}
                </div>
                <div className="mt-2 grid grid-cols-5 gap-2 max-md:grid-cols-2 max-sm:grid-cols-1">
                  {num("sundayOtTier1Hours", "Sunday: first ... hours")}
                  {num("sundayOtTier1Multiplier", "at x")}
                  {num("sundayOtTier2Hours", "then up to ... hours")}
                  {num("sundayOtTier2Multiplier", "at x")}
                  {num("sundayOtMultiplier", "past that x")}
                </div>
                <div className="mt-2 grid grid-cols-5 gap-2 max-md:grid-cols-2 max-sm:grid-cols-1">
                  {num("holidayOtTier1Hours", "Public holiday: first ... hours")}
                  {num("holidayOtTier1Multiplier", "at x")}
                  {num("holidayOtTier2Hours", "then up to ... hours")}
                  {num("holidayOtTier2Multiplier", "at x")}
                  {num("holidayOtMultiplier", "past that x")}
                </div>
                <Toggle
                  checked={draft.restDayOtNeedsApproval === "true"}
                  onChange={(v) => field("restDayOtNeedsApproval", v ? "true" : "false")}
                  label="Sunday and holiday overtime needs a supervisor's confirm"
                  hint="On: Sunday and holiday hours become overtime requests and pay only once confirmed, like weekday overtime. 0 hours in a band turns that band off."
                />
                <Toggle
                  checked={draft.brokenPunchCreditsFullDay !== "false"}
                  onChange={(v) => field("brokenPunchCreditsFullDay", v ? "true" : "false")}
                  label="Forgot to punch IN: still count the day"
                  hint="Tapped in and out in the same minute at knock-off gets a normal shift instead of an absence. Off = the day is an absence (charged once)."
                />
              </div>
              <details className="rounded-md border border-border bg-bg/50 px-2 py-1.5">
                <summary className="cursor-pointer text-[11px] font-semibold text-ink-secondary">4 · Statutory (EPF / SOCSO / SKBBK / EIS): follows the law, usually leave as is</summary>
                <div className="mt-2 grid grid-cols-3 gap-2 max-md:grid-cols-1">
                  {num("epfEmployeePct", "EPF employee %")}
                  {num("epfEmployerPct", "EPF employer %, wages to RM 5,000")}
                  {num("epfEmployerHighPct", "EPF employer %, wages above RM 5,000")}
                  {num("epfEmployer60Pct", "EPF employer %, aged 60 and over")}
                  {num("socsoEmployeePct", "SOCSO employee %")}
                  {num("socsoEmployerPct", "SOCSO employer %")}
                  {num("socsoEmployer60Pct", "SOCSO employer %, aged 60 and over")}
                  {num("skbbkEmployeePct", "SKBBK (Lindung 24 Jam) employee %")}
                  {num("eisEmployeePct", "EIS employee %")}
                  {num("eisEmployerPct", "EIS employer %")}
                  {num("socsoWageCeiling", "SOCSO / SKBBK / EIS wage ceiling (RM)")}
                </div>
              </details>
              <Field label="Note (optional)">
                <input className={inputCls} value={draft.note} onChange={(e) => field("note", e.target.value)} />
              </Field>
              <div className="flex items-center gap-2">
                <button type="button" className={primaryBtn} disabled={!!problem || saving} onClick={() => void save()}>
                  {saving ? "Saving..." : "Save scheduled change"}
                </button>
                <button type="button" className={ghostBtn} disabled={saving} onClick={() => setDraft(null)}>
                  Cancel
                </button>
                {problem && <span className="text-[10.5px] text-err">{problem}</span>}
              </div>
              <p className="text-[10.5px] text-ink-muted">Takes effect ON the chosen date for punches, working hours and payroll.</p>
            </div>
            <Explainer r={draftRules} />
          </div>
        )}
      </div>
      </div>
    </>
  );
}
