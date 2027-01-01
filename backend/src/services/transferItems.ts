import type { SupabaseClient } from "@supabase/supabase-js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- no generated Database type; the scm client is untyped everywhere
export type ScmClient = SupabaseClient<any, any, any>;

export type TransferName = "connect_signal" | "connect_case_received" | "hris_clock";

/** What happened to one send. `refused`: the other side read it and said no, so the same send again cannot work.
 *  `unclear`: no answer, or an answer that does not say whether it was taken. */
export type SendOutcome = { result: "sent" | "refused" | "unclear"; reason: string | null };

export const SIGNAL_RETRY_MS = 30 * 60_000;
export const SIGNAL_MAX_TRIES = 6;
export const SENT_KEPT_MS = 30 * 86_400_000;

const AGAIN_MAY_WORK = new Set([408, 425, 429]);

/** Reads a Houzs Connect answer: a 4xx is a refusal, except "too busy" and "too slow". */
export function connectOutcome(r: { ok: boolean; httpCode: number | null; error: string | null }): SendOutcome {
  if (r.ok) return { result: "sent", reason: null };
  const refused = r.httpCode != null && r.httpCode < 500 && !AGAIN_MAY_WORK.has(r.httpCode);
  return { result: refused ? "refused" : "unclear", reason: r.error ?? (r.httpCode == null ? "No answer" : `HTTP ${r.httpCode}`) };
}

/** The item as shown on System Health: a document or staff number, never a name or phone. */
export function transferItemLabel(transfer: TransferName, key: string): string {
  if (transfer === "hris_clock") {
    const [no, at] = key.split("|");
    return at ? `Staff ${no}, clock-in ${at.slice(0, 16).replace("T", " ")} UTC` : `Staff ${no}`;
  }
  if (transfer === "connect_case_received") return `"Case received" WhatsApp, ${key}`;
  const [kind, ref, signal] = key.split(":");
  return kind === "balance_paid" ? `Balance paid, ${ref}` : `${signal === "case_closed" ? "Service case closed" : "Service trip done"}, case ${ref}`;
}

type NewItem = {
  transfer: TransferName;
  key: string;
  companyId: number | null;
  params: Record<string, unknown>;
  status: "pending" | "failed";
  reason: string | null;
};

/** Written before the send, so a run that stops half way still leaves a record. The newest send for a key replaces the
 *  older one. Never throws: a record that cannot be written must not stop the send. Returns the record's stamp. */
export async function openTransferItem(sb: ScmClient, item: NewItem, nowMs: number): Promise<string> {
  const now = new Date(nowMs).toISOString();
  try {
    const { error } = await sb.from("transfer_log").upsert({
      transfer: item.transfer,
      item_key: item.key,
      company_id: item.companyId,
      params: item.params,
      status: item.status,
      reason: item.reason,
      attempts: 1,
      queued_at: now,
      next_try_at: item.status === "pending" ? new Date(nowMs + SIGNAL_RETRY_MS).toISOString() : null,
      sent_at: null,
      closed_at: null,
      closed_by: null,
      updated_at: now,
    }, { onConflict: "transfer,item_key" });
    if (error) console.error(`[transfer-items] open ${item.transfer}: ${error.message}`);
  } catch (e) {
    console.error(`[transfer-items] open ${item.transfer}:`, (e as Error).message);
  }
  return now;
}

/** Writes the answer on the record, unless a newer send has replaced it. Never throws. */
export async function settleTransferItem(
  sb: ScmClient,
  of: { transfer: TransferName; key: string; stamp: string },
  to: { status: "sent" | "refused" | "failed" | "pending" | "closed"; reason: string | null },
  nowMs: number,
): Promise<void> {
  const now = new Date(nowMs).toISOString();
  const done = to.status !== "pending";
  try {
    const { error } = await sb.from("transfer_log")
      .update({
        status: to.status, reason: to.reason, updated_at: now,
        ...(done ? { next_try_at: null } : {}),
        ...(to.status === "sent" ? { sent_at: now } : {}),
        ...(to.status === "closed" ? { closed_at: now } : {}),
      })
      .eq("transfer", of.transfer).eq("item_key", of.key).eq("queued_at", of.stamp);
    if (error) console.error(`[transfer-items] settle ${of.transfer}: ${error.message}`);
  } catch (e) {
    console.error(`[transfer-items] settle ${of.transfer}:`, (e as Error).message);
  }
}

/** The status after one try of a signal that is safe to send again. */
export function afterTry(o: SendOutcome, attempts: number): { status: "sent" | "refused" | "failed" | "pending"; reason: string | null } {
  if (o.result === "sent") return { status: "sent", reason: null };
  if (o.result === "refused") return { status: "refused", reason: o.reason };
  return { status: attempts >= SIGNAL_MAX_TRIES ? "failed" : "pending", reason: o.reason };
}

/** Either a message to send, a decision that there is nothing to send, or a read that failed before the decision. */
export type Prepared<T> = { send: T; unread: null } | { send: null; unread: string | null };

/** The first try of a signal that only moves a label in Houzs Connect, with its record. Sending it twice changes nothing. */
export async function firstSignalTry<T>(
  sb: ScmClient | null,
  item: { key: string; companyId: number | null; params: Record<string, unknown> },
  prepared: Prepared<T>,
  post: (message: T) => Promise<{ ok: boolean; httpCode: number | null; error: string | null }>,
): Promise<SendOutcome | null> {
  if (prepared.send === null && prepared.unread === null) return null;
  const stamp = sb && await openTransferItem(sb, {
    ...item, transfer: "connect_signal", status: "pending", reason: prepared.unread ?? "Sent, no answer recorded yet",
  }, Date.now());
  if (prepared.send === null) return { result: "unclear", reason: prepared.unread };
  const outcome = connectOutcome(await post(prepared.send));
  if (sb && stamp) await settleTransferItem(sb, { transfer: "connect_signal", key: item.key, stamp }, afterTry(outcome, 1), Date.now());
  return outcome;
}
