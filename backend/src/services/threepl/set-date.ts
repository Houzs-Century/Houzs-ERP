import type { Env } from "../../types";
import { getSupabaseService } from "../../db/supabase";
import { bindAuditSession } from "../audit-session";
import { scheduleDeliveryHandler } from "../../scm/routes/delivery-planning";
import { SCM_SYSTEM_STAFF_ID } from "../../scm/middleware/auth";
import { isRealDate } from "../../scm/lib/my-time";
import { listDeliveries } from "./deliveries";
import { recordEvent, type ThreeplUser } from "./session";
import type { Db } from "./db";

export type DateOutcome =
  | { ok: true; soDocNo: string; plannedDate: string }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string };

export type ScheduleCall = (input: {
  env: Env; companyId: number; target: { type: "so" | "do"; id: string }; date: string; actorLabel: string;
}) => Promise<{ status: number; body: unknown }>;

/** The Delivery Planning board's own schedule handler, run for one order (or one delivery order of a split order) with the 3PL person as the actor. */
export const callBoardSchedule: ScheduleCall = async ({ env, companyId, target, date, actorLabel }) => {
  const sb = getSupabaseService(env);
  bindAuditSession(sb, { impersonatorId: null, impersonatorEmail: null, impersonatorName: null, actingStaffName: actorLabel, via: "3pl-portal" });
  const vars = new Map<string, unknown>([
    ["supabase", sb],
    ["user", { id: SCM_SYSTEM_STAFF_ID, name: actorLabel }],
    ["houzsUser", undefined],
    ["scmWriteBypassed", false],
    ["companyId", companyId],
    ["allowedCompanyIds", [companyId]],
  ]);
  let captured: { body: unknown; status: number } | null = null;
  const synthetic = {
    env,
    req: {
      param: (k: string) => (k === "type" ? target.type : k === "id" ? target.id : undefined),
      json: async () => ({ scheduleDate: date }),
    },
    get: (k: string) => vars.get(k),
    set: (k: string, v: unknown) => { vars.set(k, v); },
    json: (b: unknown, s?: number) => {
      captured = { body: b, status: s ?? 200 };
      return new Response(null, { status: s ?? 200 });
    },
  };
  await scheduleDeliveryHandler(synthetic as unknown as Parameters<typeof scheduleDeliveryHandler>[0]);
  const res = captured as { body: unknown; status: number } | null;
  return res ?? { status: 500, body: { error: "no_response" } };
};

let schedule: ScheduleCall = callBoardSchedule;

/** Tests only: stand in for the board's schedule door. Returns the undo. */
export function useScheduleForTests(fn: ScheduleCall): () => void {
  const before = schedule;
  schedule = fn;
  return () => { schedule = before; };
}

function refusal(status: number, body: unknown): DateOutcome {
  const code = String((body as { error?: unknown } | null)?.error ?? "");
  if (status === 409 || code.includes("conflict") || code.includes("lease")) {
    return { ok: false, status: 409, error: "This order is being changed right now. Refresh and try again in a minute." };
  }
  if (status === 404) return { ok: false, status: 404, error: "Delivery not found." };
  return { ok: false, status: 500, error: "The date could not be saved. Try again." };
}

/** The 3PL sets the delivery date of one of its own open Delivery Orders: the Sales Order's planned date moves, or only this one's when the order is split. */
export async function setDeliveryDate(
  env: Env, db: Db, who: ThreeplUser & { ip: string | null }, input: { key: unknown; date: unknown },
): Promise<DateOutcome> {
  const date = typeof input.date === "string" ? input.date.trim() : "";
  if (!isRealDate(date)) return { ok: false, status: 400, error: "Choose a delivery date." };
  const key = typeof input.key === "string" ? input.key.trim() : "";
  if (!key) return { ok: false, status: 400, error: "Choose the delivery." };
  const job = (await listDeliveries(db, who)).find((j) => j.key === key);
  if (!job || !job.soDocNo) return { ok: false, status: 404, error: "Delivery not found." };
  if (job.done) return { ok: false, status: 409, error: "This delivery is marked delivered, so its date cannot change here." };
  const actorLabel = `${who.name} (${who.threeplName}, 3PL)`;
  let res: { status: number; body: unknown };
  try {
    res = await schedule({ env, companyId: who.companyId, target: job.split ? { type: "do", id: job.key } : { type: "so", id: job.soDocNo }, date, actorLabel });
  } catch (e) {
    console.error("[threepl] schedule door threw:", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return { ok: false, status: 500, error: "The date could not be saved. Try again." };
  }
  if (res.status >= 400) return refusal(res.status, res.body);
  await recordEvent(db, {
    kind: "delivery_date_set", companyId: who.companyId, threeplId: who.threeplId, userId: who.id, subject: job.soDocNo, ip: who.ip,
    detail: { from: job.plannedDate, to: date, doNo: job.doNo },
  });
  return { ok: true, soDocNo: job.soDocNo, plannedDate: date };
}
