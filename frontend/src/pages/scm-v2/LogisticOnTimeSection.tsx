// Logistic Overview · on-time delivery (owner 2026-11-08). The rate for the period and
// per lorry, driver and region; every figure opens the orders behind it. Worked out on
// the server (GET /logistic-overview/on-time); this only renders.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { fmtDate } from "../../../../shared/src/vendor/shared/format";
import { Panel } from "../../components/scm-v2/OverviewKit";
import { FigureTable, type Figure } from "../../components/scm-v2/FigureTable";
import { Tile } from "../../components/scm-v2/Charts";
import { DrillDrawer, col, type Drill } from "../../components/scm-v2/DrillDrawer";
import { ON_TIME_LABEL, ratePctText, type OnTimeData, type OnTimeGroup, type OnTimeOrder, type OnTimeResult } from "../../vendor/scm/lib/on-time-queries";

const daysText = (o: OnTimeOrder) => (o.result === "ON_TIME" ? "On time" : o.result === "EARLY" ? `${-o.daysLate} early` : `${o.daysLate} late`);

function GroupTable({ title, rows, onPick }: { title: string; rows: OnTimeGroup[]; onPick: (g: OnTimeGroup) => void }) {
  const figures: Array<Figure<OnTimeGroup>> = [
    { k: "key", label: title, left: true, phone: "name", tone: (g) => (g.key === "Not recorded" ? "text-ink-muted" : "text-primary"), cell: (g) => g.key },
    { k: "delivered", label: "Delivered", phone: "line", cell: (g) => g.delivered, say: (g) => `${g.delivered} delivered` },
    { k: "rate", label: "On-time rate", phone: "main", tone: (g) => (g.ratePct != null && g.ratePct < 80 ? "font-semibold text-err" : ""), cell: (g) => ratePctText(g.ratePct) },
    { k: "late", label: "Late", phone: "line", tone: (g) => (g.late ? "text-err" : ""), cell: (g) => g.late, say: (g) => (g.late ? `${g.late} late` : null) },
    { k: "open", label: "Late, not delivered", phone: "line", tone: (g) => (g.lateOpen ? "text-warning-text" : ""), cell: (g) => g.lateOpen, say: (g) => (g.lateOpen ? `${g.lateOpen} late and not delivered` : null) },
  ];
  return <FigureTable rows={rows} figures={figures} rowKey={(g) => g.key} onRow={onPick} rowAction={null} sort={null} height={320} empty={`${title}: nothing delivered.`} />;
}

export function LogisticOnTimeSection({ data, loading, error }: { data: OnTimeData | null; loading: boolean; error: string | null }) {
  const navigate = useNavigate();
  const [drill, setDrill] = useState<Drill<OnTimeOrder> | null>(null);
  const open = (title: string, keep: (o: OnTimeOrder) => boolean) => setDrill({
    title, subtitle: data ? `${fmtDate(data.from)} – ${fmtDate(data.to)}` : "", rowKey: (o) => o.soDocNo, groupBy: null,
    rows: (data?.orders ?? []).filter(keep), onRow: (o) => navigate(`/scm/sales-orders/${o.soDocNo}`),
    columns: [
      col<OnTimeOrder>("Result", true, (o) => ON_TIME_LABEL[o.result], (o) => ON_TIME_LABEL[o.result], null, null, "line"),
      col<OnTimeOrder>("SO", true, (o) => <span className="text-primary">{o.soDocNo}</span>, (o) => o.soDocNo, null, null, "line"),
      col<OnTimeOrder>("Customer", true, (o) => o.customer ?? "—", (o) => o.customer ?? "", null, null, "name"),
      col<OnTimeOrder>("Promised", false, (o) => fmtDate(o.promised), null, null, null, "line"),
      col<OnTimeOrder>("Delivered", false, (o) => fmtDate(o.delivered), null, null, null, "line"),
      col<OnTimeOrder>("Days", false, (o) => <span className={o.daysLate > 0 ? "text-err" : ""}>{daysText(o)}</span>, null, null, null, "main"),
      col<OnTimeOrder>("Lorry", true, (o) => o.lorry ?? "—", (o) => o.lorry ?? "", null, null, "line"),
      col<OnTimeOrder>("Driver", true, (o) => o.driver ?? "—", (o) => o.driver ?? "", null, null, "line"),
      col<OnTimeOrder>("Failed stops", false, (o) => <span className={o.failedAttempts ? "text-err" : ""}>{o.failedAttempts ?? 0}</span>, (o) => (o.failedAttempts ? String(o.failedAttempts) : ""), null, null, "line"),
    ],
  });
  const byResult = (r: OnTimeResult) => (o: OnTimeOrder) => o.result === r;
  const groupKeep = (field: "lorry" | "driver" | "region", g: OnTimeGroup) => (o: OnTimeOrder) => (o[field] ?? "Not recorded") === g.key;
  const ex = data?.excluded;
  const left = ex ? [ex.offPeninsula && `${ex.offPeninsula} to East Malaysia or Singapore`, ex.noPromise && `${ex.noPromise} with no delivery date`, ex.noDeliveryTime && `${ex.noDeliveryTime} closed without a delivery time`].filter(Boolean) : [];

  return (
    <Panel phone="closed" title="On-time delivery" note={data ? `${ratePctText(data.ratePct)} on time` : null} how={[
      "Promised date: the date agreed when it was moved, else the customer's own date. On-time rate: delivered on time or early ÷ all delivered. Late and not delivered, and failed stops, are not in the rate.",
      `East Malaysia and Singapore are left out.${left.length ? ` Left out in this period: ${left.join(" · ")}.` : ""}`,
      "Lorry and driver come from the latest delivery order's crew, else from its lorry run.",
    ]}>
      {error && <p className="text-[12.5px] text-err">Could not load: {error}</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <Tile label="On-time rate" tone={data?.ratePct != null && data.ratePct < 80 ? "bad" : "good"} trend={null} onClick={() => open("Delivered in the period", (o) => o.result !== "LATE_OPEN")}
          value={loading ? "…" : ratePctText(data?.ratePct ?? null)} note={data ? `${data.onTime + data.early} of ${data.delivered} delivered` : ""} />
        <Tile label="On time" tone="good" trend={null} onClick={() => open("On time", byResult("ON_TIME"))} value={loading ? "…" : String(data?.onTime ?? 0)} note="on the promised date" />
        <Tile label="Early" tone="main" trend={null} onClick={() => open("Early", byResult("EARLY"))} value={loading ? "…" : String(data?.early ?? 0)} note="before the promised date" />
        <Tile label="Late" tone="bad" trend={null} onClick={() => open("Late", byResult("LATE"))} value={loading ? "…" : String(data?.late ?? 0)} note="after the promised date" />
        <Tile label="Late, not delivered" tone="warn" trend={null} onClick={() => open("Late, not delivered", byResult("LATE_OPEN"))} value={loading ? "…" : String(data?.lateOpen ?? 0)} note="past the promised date" />
        <Tile label="Failed stops" tone="warn" trend={null} onClick={() => open("Orders with a failed stop", (o) => (o.failedAttempts ?? 0) > 0)} value={loading ? "…" : String(data?.failedStops ?? 0)} note="the crew came, not delivered" />
      </div>
      {data && (
        <div className="mt-4 grid gap-4 xl:grid-cols-3 [&>*]:min-w-0">
          <GroupTable title="Lorry" rows={data.byLorry} onPick={(g) => open(`Lorry · ${g.key}`, groupKeep("lorry", g))} />
          <GroupTable title="Driver" rows={data.byDriver} onPick={(g) => open(`Driver · ${g.key}`, groupKeep("driver", g))} />
          <GroupTable title="Region" rows={data.byRegion} onPick={(g) => open(`Region · ${g.key}`, groupKeep("region", g))} />
        </div>
      )}
      <DrillDrawer drill={drill} onClose={() => setDrill(null)} />
    </Panel>
  );
}
