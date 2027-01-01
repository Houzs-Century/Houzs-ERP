import type { Env } from "../types";
import { getSupabaseService } from "../db/supabase";
import { isConnectConfigured } from "./connect";
import { postServiceCaseSignal, prepareServiceCaseSignal, type ServiceCaseSignal } from "./assrConnectSignals";
import { postBalancePaid, prepareBalancePaid } from "../scm/lib/connect-balance-paid";
import {
  SENT_KEPT_MS, SIGNAL_RETRY_MS, afterTry, connectOutcome, settleTransferItem,
  type Prepared, type ScmClient, type SendOutcome,
} from "./transferItems";

const PER_RUN = 20;

type Params =
  | { kind: "balance_paid"; docNo: string; companyId: number; amountSen: number }
  | { kind: "service_case"; caseId: number; signal: ServiceCaseSignal };

type Row = { id: string; item_key: string; params: Params; attempts: number; queued_at: string };

async function tryOnce<T>(
  prepared: Prepared<T>,
  post: (m: T) => Promise<{ ok: boolean; httpCode: number | null; error: string | null }>,
): Promise<SendOutcome | "not_needed"> {
  if (prepared.send !== null) return connectOutcome(await post(prepared.send));
  return prepared.unread ? { result: "unclear", reason: prepared.unread } : "not_needed";
}

function tryAgain(env: Env, sb: ScmClient, p: Params): Promise<SendOutcome | "not_needed"> {
  return p.kind === "balance_paid"
    ? prepareBalancePaid(sb, env, p).then((m) => tryOnce(m, (x) => postBalancePaid(env, x)))
    : prepareServiceCaseSignal(env, p.caseId, p.signal, true).then((m) => tryOnce(m, (x) => postServiceCaseSignal(env, x)));
}

/** The 30-minute job: tries again the signals Houzs Connect never answered. Only signals that move a label are here; a
 *  message to a customer is never in this list. The order or case is read again first, so an old signal is never sent
 *  over a newer state. */
export async function retryConnectSignals(env: Env, nowMs: number): Promise<{ tried: number; sent: number; open: number }> {
  const out = { tried: 0, sent: 0, open: 0 };
  if (!isConnectConfigured(env)) return out;
  const sb: ScmClient = getSupabaseService(env);
  const now = new Date(nowMs).toISOString();
  const { data, error } = await sb.from("transfer_log")
    .select("id, item_key, params, attempts, queued_at")
    .eq("transfer", "connect_signal").eq("status", "pending").lte("next_try_at", now)
    .order("next_try_at", { ascending: true }).limit(PER_RUN);
  if (error) throw new Error(`the signals waiting for Houzs Connect could not be read: ${error.message}`);

  for (const row of data as Row[]) {
    const attempts = row.attempts + 1;
    const { data: claimed, error: claimErr } = await sb.from("transfer_log")
      .update({ attempts, next_try_at: new Date(nowMs + SIGNAL_RETRY_MS).toISOString(), updated_at: now })
      .eq("id", row.id).eq("status", "pending").eq("attempts", row.attempts).eq("queued_at", row.queued_at)
      .select("id");
    if (claimErr || !claimed.length) continue;
    out.tried += 1;
    const outcome = await tryAgain(env, sb, row.params);
    const to = outcome === "not_needed" ? { status: "closed" as const, reason: "No longer needed" } : afterTry(outcome, attempts);
    await settleTransferItem(sb, { transfer: "connect_signal", key: row.item_key, stamp: row.queued_at }, to, Date.now());
    if (to.status === "sent") out.sent += 1;
    else if (to.status !== "closed") out.open += 1;
  }

  const { error: purgeErr } = await sb.from("transfer_log").delete()
    .in("status", ["sent", "closed"]).lt("updated_at", new Date(nowMs - SENT_KEPT_MS).toISOString());
  if (purgeErr) console.error(`[connect-signals] old records not removed: ${purgeErr.message}`);
  return out;
}
