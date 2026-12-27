import type { Env } from "../types";
import { normalizePhone } from "../scm/shared/phone";
import {
  CONNECT_SERVICE_CASE_CLOSED_AUTOMATION,
  CONNECT_SERVICE_LEG_COMPLETED_AUTOMATION,
  buildServiceCaseSignal,
  isConnectConfigured,
  postConnectContact,
} from "./connect";

export type ServiceCaseSignal = "leg_completed" | "case_closed";

const AUTOMATION_OF = {
  leg_completed: CONNECT_SERVICE_LEG_COMPLETED_AUTOMATION,
  case_closed: CONNECT_SERVICE_CASE_CLOSED_AUTOMATION,
} as const;

/** Tell Houzs Connect that a Service Case leg was done or the case was closed, so
 *  the customer's conversation moves stage. Sends the customer nothing, never
 *  throws, and does nothing without Connect or a usable phone. */
export async function signalServiceCase(env: Env, caseId: number, signal: ServiceCaseSignal): Promise<void> {
  if (!isConnectConfigured(env)) return;
  try {
    // company-scope: the caller already admitted this case under its own company predicate
    const row = await env.DB.prepare(`SELECT assr_no, customer_name, phone, company_id FROM assr_cases WHERE id = ?`)
      .bind(caseId)
      .first<{ assr_no: string | null; customer_name: string | null; phone: string | null; company_id: number | null }>();
    const phone = normalizePhone(row?.phone ?? null);
    const assrNo = String(row?.assr_no ?? "").trim();
    if (!phone || !assrNo) return;
    const res = await postConnectContact(
      env,
      buildServiceCaseSignal(phone, String(row?.customer_name ?? ""), assrNo, AUTOMATION_OF[signal]),
      row?.company_id ?? null,
      { expectTrigger: false },
    );
    if (!res.ok) console.error(`[assr.connect-signal] ${signal} failed (${assrNo}): ${res.error}`);
  } catch (e) {
    console.error(`[assr.connect-signal] ${signal} failed:`, (e as Error).message);
  }
}
