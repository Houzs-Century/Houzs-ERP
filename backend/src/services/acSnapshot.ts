
import type { Env, ACSalesOrder, ACPurchaseOrderDoc } from "../types";
import { AutoCountClient, dateOnly, routeRegion } from "./autocount";
import { writeLog } from "./logger";
import { runSOBackfill } from "./acSnapshotBackfill";

export type SnapshotKind = "SO" | "PO";

export interface SnapshotResult {
  kind: SnapshotKind;
  fetched: number;
  stored: number;
  failed: number;
  snapshotAt: string;
  message: string;
}

const FLUSH_AT = 400;

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * AutoCount writes Cancelled as the string "T"/"F" on some endpoints and a
 * real boolean on others. Treat every shape as the same question.
 */
export function isCancelled(v: unknown): boolean {
  if (v === true || v === 1) return true;
  const s = String(v ?? "").trim().toUpperCase();
  return s === "T" || s === "TRUE" || s === "1";
}

async function recordRun(
  env: Env,
  kind: SnapshotKind,
  triggerType: "MANUAL" | "SCHEDULED",
  status: "SYNCED" | "FAILED",
  r: { fetched: number; stored: number; failed: number; message: string },
  startedAt: string
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO ac_snapshot_runs
       (kind, trigger_type, status, fetched, stored, failed, message, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      kind,
      triggerType,
      status,
      r.fetched,
      r.stored,
      r.failed,
      r.message,
      startedAt,
      new Date().toISOString()
    )
    .run();
}

function sinceArgument(lastModified: string | null): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(lastModified ?? "");
  if (!m) return null;
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - 2));
  return `${day.toISOString().slice(0, 10)}${m[4]}`;
}

/**
 * Sales Order snapshot, including the orders routeRegion() rejects. An empty
 * table is filled from /SalesOrder/getAll; after that only /SalesOrder/getSince
 * is read, because the whole book does not fit in one Worker run. A scheduled
 * run then backfills older orders one bounded slice at a time, and a backfill
 * error is reported in the message without failing the run.
 * An older `snapshot_at` does not mean AutoCount stopped returning the order.
 */
export async function runSOSnapshot(
  env: Env,
  triggerType: "MANUAL" | "SCHEDULED"
): Promise<SnapshotResult> {
  const rid = crypto.randomUUID();
  const startedAt = new Date();
  const snapshotAt = startedAt.toISOString();
  const client = new AutoCountClient(env, rid);

  let fetched = 0;
  let stored = 0;
  let failed = 0;
  let batch: unknown[][] = [];
  let unstored = new Set<string>();

  const toRow = (o: ACSalesOrder): unknown[] => [
    String(o.DocNo),
    dateOnly(o.DocDate),
    o.Ref ?? null,
    o.SOUDF_BRANDING ?? null,
    o.DebtorName ?? null,
    o.SalesLocation ?? null,
    o.SalesAgent ?? null,
    o.SOUDF_VENUE ?? null,
    num(o.Total),
    num(o.SOUDF_BALANCE),
    o.Remark2 ?? null,
    o.TransferTo ?? null,
    o.SOUDF_ToPONo ?? null,
    o.LastModified ?? null,
    routeRegion(o),
    JSON.stringify(o),
    snapshotAt,
  ];

  const flush = async () => {
    if (batch.length === 0) return;
    const rows = batch;
    batch = [];
    const values = rows.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",");
    try {
      await env.DB.prepare(
        `INSERT INTO ac_snapshot_sales_orders
           (doc_no, doc_date, ref, branding, debtor_name, sales_location, sales_agent,
            venue, local_total, balance, remark2, transfer_to, po_doc_no, last_modified,
            region_route, raw, snapshot_at)
         VALUES ${values}
         ON CONFLICT(doc_no) DO UPDATE SET
           doc_date = excluded.doc_date,
           ref = excluded.ref,
           branding = excluded.branding,
           debtor_name = excluded.debtor_name,
           sales_location = excluded.sales_location,
           sales_agent = excluded.sales_agent,
           venue = excluded.venue,
           local_total = excluded.local_total,
           balance = excluded.balance,
           remark2 = excluded.remark2,
           transfer_to = excluded.transfer_to,
           po_doc_no = excluded.po_doc_no,
           last_modified = excluded.last_modified,
           region_route = excluded.region_route,
           raw = excluded.raw,
           snapshot_at = excluded.snapshot_at`
      )
        .bind(...rows.flat())
        .run();
      stored += rows.length;
    } catch (err) {
      failed += rows.length;
      for (const r of rows) unstored.add(String(r[0]));
      console.error(`[ac-snapshot-so][${rid}] batch failed (${rows.length} rows)`, err);
    }
  };

  try {
    const newest = await env.DB.prepare(
      `SELECT max(last_modified) AS last_modified FROM ac_snapshot_sales_orders`
    ).first<{ last_modified: string | null }>();
    const since = sinceArgument(newest?.last_modified ?? null);
    const data = since ? await client.getSince(since) : await client.getAll();

    for (const o of data as ACSalesOrder[]) {
      fetched++;
      if (!o?.DocNo) continue;
      batch.push(toRow(o));
      if (batch.length >= FLUSH_AT) await flush();
    }
    await flush();

    let message = `SO snapshot: fetched=${fetched} stored=${stored} failed=${failed} since=${since ?? "all"}`;
    const incremental = { stored, failed };
    if (triggerType === "SCHEDULED" && failed === 0) {
      const store = async (orders: ACSalesOrder[]) => {
        unstored = new Set();
        for (const o of orders) {
          batch.push(toRow(o));
          if (batch.length >= FLUSH_AT) await flush();
        }
        await flush();
        return unstored;
      };
      try {
        message += `; ${await runSOBackfill(env, client, store)}`;
      } catch (err) {
        message += `; backfill failed: ${(err as Error).message || String(err)}`;
        console.error(`[ac-snapshot-so][${rid}] backfill failed`, err);
      }
    }
    ({ stored, failed } = incremental);
    const result: SnapshotResult = { kind: "SO", fetched, stored, failed, snapshotAt, message };
    await writeLog(env, {
      requestId: rid,
      type: `AC_SNAPSHOT_SO_${triggerType}`,
      startedAt,
      endedAt: new Date(),
      status: failed === 0 ? "SYNCED" : "FAILED",
      message,
    });
    await recordRun(env, "SO", triggerType, failed === 0 ? "SYNCED" : "FAILED", result, snapshotAt);
    return result;
  } catch (err: any) {
    const message = err?.message || String(err);
    await writeLog(env, {
      requestId: rid,
      type: `AC_SNAPSHOT_SO_${triggerType}`,
      startedAt,
      endedAt: new Date(),
      status: "FAILED",
      message,
    });
    await recordRun(
      env,
      "SO",
      triggerType,
      "FAILED",
      { fetched, stored, failed, message },
      snapshotAt
    ).catch(() => {});
    throw err;
  }
}

/**
 * Full Purchase Order header snapshot via /PurchaseOrder/getAll — including
 * cancelled and completed documents, which the outstanding-only line pull
 * cannot see.
 */
export async function runPOSnapshot(
  env: Env,
  triggerType: "MANUAL" | "SCHEDULED"
): Promise<SnapshotResult> {
  const rid = crypto.randomUUID();
  const startedAt = new Date();
  const snapshotAt = startedAt.toISOString();
  const client = new AutoCountClient(env, rid);

  let fetched = 0;
  let stored = 0;
  let failed = 0;
  let batch: unknown[][] = [];

  const flush = async () => {
    if (batch.length === 0) return;
    const rows = batch;
    batch = [];
    const values = rows.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",");
    try {
      await env.DB.prepare(
        `INSERT INTO ac_snapshot_purchase_orders
           (doc_no, doc_date, ref, so_doc_no, creditor_code, creditor_name,
            purchase_location, doc_status, cancelled, local_ex_tax, local_net_total,
            final_total, currency_code, last_modified, raw, snapshot_at)
         VALUES ${values}
         ON CONFLICT(doc_no) DO UPDATE SET
           doc_date = excluded.doc_date,
           ref = excluded.ref,
           so_doc_no = excluded.so_doc_no,
           creditor_code = excluded.creditor_code,
           creditor_name = excluded.creditor_name,
           purchase_location = excluded.purchase_location,
           doc_status = excluded.doc_status,
           cancelled = excluded.cancelled,
           local_ex_tax = excluded.local_ex_tax,
           local_net_total = excluded.local_net_total,
           final_total = excluded.final_total,
           currency_code = excluded.currency_code,
           last_modified = excluded.last_modified,
           raw = excluded.raw,
           snapshot_at = excluded.snapshot_at`
      )
        .bind(...rows.flat())
        .run();
      stored += rows.length;
    } catch (err) {
      failed += rows.length;
      console.error(`[ac-snapshot-po][${rid}] batch failed (${rows.length} rows)`, err);
    }
  };

  try {
    const data = await client.getAllPODocs();

    for (const o of data as ACPurchaseOrderDoc[]) {
      fetched++;
      if (!o?.DocNo) continue;
      batch.push([
        String(o.DocNo),
        dateOnly(o.DocDate),
        o.Ref ?? null,
        o.POUDF_SONo ?? null,
        o.CreditorCode ?? null,
        o.CreditorName ?? null,
        o.PurchaseLocation ?? null,
        o.DocStatus ?? null,
        isCancelled(o.Cancelled) ? 1 : 0,
        num(o.LocalExTax),
        num(o.LocalNetTotal),
        num(o.FinalTotal),
        o.CurrencyCode ?? null,
        o.LastModified ?? null,
        JSON.stringify(o),
        snapshotAt,
      ]);
      if (batch.length >= FLUSH_AT) await flush();
    }
    await flush();

    const message = `PO snapshot: fetched=${fetched} stored=${stored} failed=${failed}`;
    const result: SnapshotResult = { kind: "PO", fetched, stored, failed, snapshotAt, message };
    await writeLog(env, {
      requestId: rid,
      type: `AC_SNAPSHOT_PO_${triggerType}`,
      startedAt,
      endedAt: new Date(),
      status: failed === 0 ? "SYNCED" : "FAILED",
      message,
    });
    await recordRun(env, "PO", triggerType, failed === 0 ? "SYNCED" : "FAILED", result, snapshotAt);
    return result;
  } catch (err: any) {
    const message = err?.message || String(err);
    await writeLog(env, {
      requestId: rid,
      type: `AC_SNAPSHOT_PO_${triggerType}`,
      startedAt,
      endedAt: new Date(),
      status: "FAILED",
      message,
    });
    await recordRun(
      env,
      "PO",
      triggerType,
      "FAILED",
      { fetched, stored, failed, message },
      snapshotAt
    ).catch(() => {});
    throw err;
  }
}
