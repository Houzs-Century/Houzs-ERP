import type { SupabaseClient } from "@supabase/supabase-js";
import { logDpChatTap, parseDpRowKey, writeDpChatStatus } from "../scm/lib/dp-delivery-message";
import { scopeToCompanyIdOrOpen } from "../scm/lib/companyScope";
import { CHAT_MESSAGE_STATUS, chatRequestPatch } from "./chat-request-patch";
import { ChatTapLogFailed, logChatTap, writeChatRequest, type ChatTapInput, type ChatTapResult } from "./chat-callback-record";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- supabase-js schema generics; the call sites are typed
type AnySchemaClient = SupabaseClient<any, any, any, any, any>;

export const NEWER_ANSWER = "newer_answer";

const QUESTIONS: readonly (readonly string[])[] = [["confirm", "amend"], ["property"]];
/** The answers that replace each other: a new date replaces a confirmation, house details do not. */
export const sameQuestion = (a: string, b: string): boolean => QUESTIONS.some((events) => events.includes(a) && events.includes(b));

function eventIn(payload: string | null): string {
  try {
    const { event } = JSON.parse(payload ?? "{}") as { event?: unknown };
    return typeof event === "string" ? event : "";
  } catch {
    return "";
  }
}

/** Did the customer answer the same question about this document again after `at`? */
export async function answeredSince(
  sb: AnySchemaClient, doc: { docNo: string; companyId: number | null }, event: string, at: string,
): Promise<boolean> {
  const read = sb.from("wa_message_log").select("payload").eq("source", "chat-callback").eq("doc_no", doc.docNo).gt("created_at", at);
  const { data, error } = await scopeToCompanyIdOrOpen(read, doc.companyId).limit(200);
  if (error) throw new ChatTapLogFailed(error.message);
  return (data as { payload: string | null }[]).some((row) => sameQuestion(event, eventIn(row.payload)));
}

async function carriesAnswer(sb: AnySchemaClient, tap: ChatTapInput, isDeliveryJob: boolean): Promise<boolean> {
  const jobId = isDeliveryJob ? parseDpRowKey(tap.docNo) : null;
  const status = CHAT_MESSAGE_STATUS[tap.event];
  const wanted: Record<string, unknown> = isDeliveryJob
    ? (jobId && status ? { delivery_message_status: status } : {})
    : { ...chatRequestPatch(tap.event, tap.requestedDate, tap.reason, tap.property) };
  const columns = Object.keys(wanted);
  if (columns.length === 0) return true;
  const read = isDeliveryJob
    ? sb.from("dp_orders").select(columns.join(", ")).eq("id", jobId)
    : sb.from("mfg_sales_orders").select(columns.join(", ")).eq("doc_no", tap.docNo);
  const { data, error } = await scopeToCompanyIdOrOpen(read, tap.companyId).maybeSingle();
  if (error) throw new ChatTapLogFailed(error.message);
  const row = (data ?? {}) as unknown as Record<string, unknown>;
  return columns.every((c) => String(row[c] ?? "") === String(wanted[c] ?? ""));
}

async function wasWrittenBefore(sb: AnySchemaClient, tap: ChatTapInput, isDeliveryJob: boolean): Promise<boolean> {
  if (await carriesAnswer(sb, tap, isDeliveryJob)) return true;
  if (isDeliveryJob || !tap.callbackId) return false;
  const read = sb.from("mfg_so_audit_log").select("id").eq("so_doc_no", tap.docNo).eq("source", "chat-callback").like("note", `%(${tap.callbackId})%`);
  const { data, error } = await scopeToCompanyIdOrOpen(read, tap.companyId).limit(1);
  if (error) throw new ChatTapLogFailed(error.message);
  return data.length > 0;
}

async function loggedByThisAnswer(sb: AnySchemaClient, id: string | null, at: string): Promise<boolean> {
  const { data, error } = await sb.from("wa_message_log").select("created_at").eq("id", id).maybeSingle();
  if (error) throw new ChatTapLogFailed(error.message);
  return Date.parse(String((data as { created_at?: string } | null)?.created_at)) === Date.parse(at);
}

/** Puts back one answer kept during maintenance. A repeat is written again only if it never reached the document, and an older answer never replaces a newer one. */
export async function putBackTap(sb: AnySchemaClient, tap: ChatTapInput & { arrivedAt: string }, isDeliveryJob: boolean): Promise<ChatTapResult> {
  const { docNo } = tap;
  const logged = await (isDeliveryJob ? logDpChatTap : logChatTap)(sb, tap);
  const said = (so_request: ChatTapResult["so_request"]): ChatTapResult => ({ docNo, ...logged, so_request });
  if (logged.duplicate && await wasWrittenBefore(sb, tap, isDeliveryJob)) return said({ written: true });
  if (logged.duplicate && isDeliveryJob && !(await loggedByThisAnswer(sb, logged.id, tap.arrivedAt))) return said({ written: false, reason: "answered_before" });
  if (await answeredSince(sb, tap, tap.event, tap.arrivedAt)) return said({ written: false, reason: NEWER_ANSWER });
  return said(await (isDeliveryJob ? writeDpChatStatus : writeChatRequest)(sb, tap));
}
