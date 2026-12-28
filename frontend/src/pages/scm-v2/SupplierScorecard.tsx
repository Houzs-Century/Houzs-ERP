/* Procurement Overview · which supplier delays most (owner 2026-11-01: a
   scoring system; "不能都做吗？ ... 整合一下"). One table: the score is the
   headline, and the three ways of judging delay are its columns, any of which
   ranks the table:
     A. what is late now, in money × days;
     B. the score, 0–100;
     C. on time, the share of lines received by the date on the PO. */
import { useMemo } from "react";
import { fmtSen } from "../../../../shared/src/vendor/shared/format";
import { useTableSort } from "../../components/scm-v2/OverviewKit";
import { FigureTable, type Figure } from "../../components/scm-v2/FigureTable";

export type ScoreGroup = {
  key: string;
  open: { sen: number; late: number; lateSen: number };
  supplierLead: { receipts: number; onTimePct: number | null; avgDaysLate: number | null };
};
export type LateLine = { supplier: string; openQty: number; openSen: number; daysLate: number | null };

/** Receipts in the period below this make the score a guess; it is shown greyed. */
export const MIN_SCORE_RECEIPTS = 10;
const WEIGHTS = { onTime: 40, lateness: 20, overdue: 30, quality: 10 } as const;
const clamp = (x: number) => Math.max(0, Math.min(100, x));

export type Score = {
  key: string; score: number | null; onTimePct: number | null; avgDaysLate: number | null;
  lateSen: number; lateLines: number; overdueSharePct: number | null; senDays: number; qualityPct: number | null; receipts: number;
};

/** The score: on time 40, how late when late 20 (10 days late scores 0), the
 *  share of what is still to come that is past its date 30, quality cases per
 *  100 received 10 (20 per 100 scores 0). A part with no data is left out and
 *  the rest re-weighted, so a supplier is not marked down for what nobody knows. */
export function scoreSupplier(g: ScoreGroup, lateLines: readonly LateLine[], qualityPct: number | null): Score {
  const mine = lateLines.filter((l) => l.supplier === g.key && l.openQty > 0 && (l.daysLate ?? 0) > 0);
  const senDays = mine.reduce((a, l) => a + l.openSen * (l.daysLate ?? 0), 0);
  const lead = g.supplierLead;
  const parts: Array<[number, number | null]> = [
    [WEIGHTS.onTime, lead.receipts > 0 ? lead.onTimePct : null],
    [WEIGHTS.lateness, lead.receipts > 0 ? (lead.avgDaysLate == null ? 100 : clamp(100 - lead.avgDaysLate * 10)) : null],
    [WEIGHTS.overdue, g.open.sen > 0 ? clamp(100 - (g.open.lateSen / g.open.sen) * 100) : null],
    [WEIGHTS.quality, qualityPct == null ? null : clamp(100 - qualityPct * 5)],
  ];
  const known = parts.filter((p): p is [number, number] => p[1] != null);
  const weight = known.reduce((a, [w]) => a + w, 0);
  return {
    key: g.key,
    score: weight ? Math.round(known.reduce((a, [w, v]) => a + w * v, 0) / weight) : null,
    onTimePct: lead.receipts > 0 ? lead.onTimePct : null,
    avgDaysLate: lead.avgDaysLate,
    lateSen: g.open.lateSen, lateLines: g.open.late,
    overdueSharePct: g.open.sen > 0 ? Math.round((g.open.lateSen / g.open.sen) * 100) : null,
    senDays, qualityPct, receipts: lead.receipts,
  };
}

/** Supplier names as both reports spell them, so the quality rate finds its row. */
export const supplierKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function SupplierScorecard({ groups, lines, quality, onPick }: {
  groups: readonly ScoreGroup[]; lines: readonly LateLine[];
  quality: ReadonlyMap<string, number> | null; onPick: (supplier: string) => void;
}) {
  const rows = useMemo(() => groups
    .filter((g) => g.supplierLead.receipts > 0 || g.open.sen > 0)
    .map((g) => scoreSupplier(g, lines, quality?.get(supplierKey(g.key)) ?? null)), [groups, lines, quality]);
  const { sorted, sort, toggle } = useTableSort(rows, (r, k) => (r as unknown as Record<string, number | string | null>)[k] ?? null);
  const shown = sort ? sorted : [...rows].sort((a, b) => (a.score ?? 101) - (b.score ?? 101));
  const tone = (s: number | null) => (s == null ? "text-ink-muted" : s < 60 ? "text-err" : s < 80 ? "text-warning-text" : "text-synced");

  const few = (r: Score) => r.receipts < MIN_SCORE_RECEIPTS;
  const figures: Array<Figure<Score>> = [
    { k: "key", label: "Supplier", left: true, phone: "name", tone: () => "max-w-[240px] truncate", cell: (r) => r.key },
    { k: "score", label: "Score", phone: "main", tone: (r) => `font-semibold ${few(r) ? "text-ink-muted" : tone(r.score)}`,
      cell: (r) => <>{r.score ?? "—"}{few(r) && <span className="block text-[10.5px] font-normal">few receipts</span>}</> },
    { k: "lateSen", label: "Overdue now", phone: "line", tone: (r) => (r.lateSen ? "text-err" : ""),
      cell: (r) => <>{fmtSen(r.lateSen)}{r.lateLines > 0 && <span className="block text-[10.5px] text-ink-muted">{r.lateLines} line{r.lateLines === 1 ? "" : "s"}</span>}</>,
      say: (r) => (r.lateSen ? `${fmtSen(r.lateSen)} overdue, ${r.lateLines} line${r.lateLines === 1 ? "" : "s"}` : "Nothing overdue") },
    { k: "onTimePct", label: "On time", phone: "line", cell: (r) => (r.onTimePct == null ? "—" : `${r.onTimePct}%`), say: (r) => (r.onTimePct == null ? null : `${r.onTimePct}% on time`) },
    { k: "avgDaysLate", label: "Late by (average)", phone: "line", cell: (r) => (r.avgDaysLate == null ? "—" : `${r.avgDaysLate} days`), say: (r) => (r.avgDaysLate == null ? null : `${r.avgDaysLate} days late when late`) },
    { k: "overdueSharePct", label: "Overdue share", phone: "more", cell: (r) => (r.overdueSharePct == null ? "—" : `${r.overdueSharePct}%`) },
    { k: "senDays", label: "Overdue RM × days", phone: "more", cell: (r) => (r.senDays ? fmtSen(r.senDays) : "—") },
    { k: "qualityPct", label: "Quality cases", phone: "more", cell: (r) => (r.qualityPct == null ? "—" : `${r.qualityPct}%`) },
    { k: "receipts", label: "Lines received", phone: "more", cell: (r) => r.receipts },
  ];
  return <FigureTable rows={shown} figures={figures} rowKey={(r) => r.key} onRow={(r) => onPick(r.key)} rowAction="Show its overdue lines" sort={{ state: sort, onSort: toggle }} empty="No supplier has open or received lines in these 90 days." />;
}
