/** The /delivery-jobs address of a non-SO board row (DP job, project leg, service-case leg). */
export type JobRef = { sourceType: "dp" | "project" | "assr"; sourceId: string; leg: string };

type JobRow = {
  row_type?: string | null;
  so_doc_no: string;
  dp_job_type?: string | null;
  assr_id?: number | null;
  job_kind?: string | null;
};

/** The /delivery-jobs address of a board row, or null for a sales-order row. */
export function jobRefOf(o: JobRow): JobRef | null {
  if (o.row_type === "dp" && o.so_doc_no.startsWith("DP:") && o.dp_job_type)
    return { sourceType: "dp", sourceId: o.so_doc_no.slice(3), leg: o.dp_job_type };
  if (o.row_type === "project" && o.so_doc_no.startsWith("PRJ:")) {
    const [id, leg] = o.so_doc_no.slice(4).split("#");
    if (id && leg) return { sourceType: "project", sourceId: id, leg };
  }
  if (o.row_type === "assr" && o.assr_id != null && o.job_kind) {
    const seg = o.so_doc_no.split("#");
    const seq = seg.length >= 3 ? Number(seg[2]) : 1;
    const leg = Number.isFinite(seq) && seq > 1 ? `${o.job_kind}#${seq}` : o.job_kind;
    return { sourceType: "assr", sourceId: String(o.assr_id), leg };
  }
  return null;
}

/** The occurrence number encoded in a service-case board row key, or 1 for trip 1. */
export function assrSeqOf(soDocNo: string | null | undefined): number {
  const seg = (soDocNo ?? "").split("#");
  const seq = seg.length >= 3 ? Number(seg[2]) : 1;
  return Number.isFinite(seq) && seq > 1 ? seq : 1;
}

export const jobKey = (r: JobRef) => `${r.sourceType}:${r.sourceId}:${r.leg}`;

/** "Setup · PRJ-CODE" style card subtitle for a non-DO stop (null for an SO row). */
export function jobLabelOf(o: JobRow & { ref?: string | null; dp_no?: string | null }): string | null {
  const r = jobRefOf(o);
  if (!r) return null;
  const doc = r.sourceType === "dp" ? o.dp_no : o.ref;
  const [base, seq] = r.leg.split("#");
  const label = (LEG_LABEL[base] ?? base) + (seq ? ` #${seq}` : "");
  return [label, doc].filter(Boolean).join(" · ");
}

export type JobProgress = {
  source_type: string; source_id: string; leg: string;
  departed_at: string | null; arrived_at: string | null; completed_at: string | null;
  pod_photo_keys?: string[];
  departed_by?: number | null; arrived_by?: number | null; completed_by?: number | null;
  pod_notes?: string | null; pod_lat?: number | null; pod_lng?: number | null;
};

export const LEG_LABEL: Record<string, string> = {
  SETUP: "Setup", DISMANTLE: "Dismantle", SUPPLIER_PICKUP: "Supplier pickup", TRANSFER: "Transfer item",
  LORRY_SERVICE: "Lorry service", customer_pickup: "Service pickup", inspection: "Inspection", delivery: "Service / delivery back",
};

/** Job progress rows keyed by jobKey, the way the Last Mile page looks them up. */
export function progressMapOf(rows: readonly JobProgress[]): Map<string, JobProgress> {
  const m = new Map<string, JobProgress>();
  for (const p of rows) m.set(`${p.source_type}:${p.source_id}:${p.leg}`, p);
  return m;
}

/** A board row's job progress, or null for an SO row or a job with none yet. */
export function progressOfRow(progress: ReadonlyMap<string, JobProgress>, o: JobRow): JobProgress | null {
  const j = jobRefOf(o);
  return j ? progress.get(jobKey(j)) ?? null : null;
}
