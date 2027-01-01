import type { SupabaseClient } from "@supabase/supabase-js";
import { parseDpRowKey } from "../scm/lib/dp-delivery-message";
import { scopeToCompanyIdOrOpen } from "../scm/lib/companyScope";
import { CHAT_MESSAGE_STATUS, chatRequestPatch } from "./chat-request-patch";
import type { ChatTapInput, ChatTapResult } from "./chat-callback-record";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- supabase-js schema generics; the call sites are typed
type AnySchemaClient = SupabaseClient<any, any, any, any, any>;

const NOT_ON_ORDER = "logged_before_but_not_on_the_order";

/** An answer already in the message log may have stopped before the order was updated. Reads the order and says whether it carries the answer. */
export async function repeatLanded(sb: AnySchemaClient, tap: ChatTapInput, isDeliveryJob: boolean): Promise<ChatTapResult["so_request"]> {
  const jobId = isDeliveryJob ? parseDpRowKey(tap.docNo) : null;
  const status = CHAT_MESSAGE_STATUS[tap.event];
  const wanted: Record<string, unknown> = isDeliveryJob
    ? (jobId && status ? { delivery_message_status: status } : {})
    : { ...chatRequestPatch(tap.event, tap.requestedDate, tap.reason, tap.property) };
  const columns = Object.keys(wanted);
  if (columns.length === 0) return { written: false, reason: "nothing_to_write" };
  const read = isDeliveryJob
    ? sb.from("dp_orders").select(columns.join(", ")).eq("id", jobId)
    : sb.from("mfg_sales_orders").select(columns.join(", ")).eq("doc_no", tap.docNo);
  const { data, error } = await scopeToCompanyIdOrOpen(read, tap.companyId).maybeSingle();
  if (error) return { written: false, reason: error.message.slice(0, 160) };
  const row = (data ?? {}) as unknown as Record<string, unknown>;
  return columns.every((c) => String(row[c] ?? "") === String(wanted[c] ?? "")) ? { written: true } : { written: false, reason: NOT_ON_ORDER };
}
