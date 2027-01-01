import type { Env } from "../types";
import { getSupabaseService, isSupabaseConfigured } from "../db/supabase";
import { demoCompanyCheck } from "./demoCompany";
import { firstSignalTry, type Prepared } from "./transferItems";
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

type CaseMessage = { contact: ReturnType<typeof buildServiceCaseSignal>; companyId: number | null };

/** The signal for one case as the case stands now. */
export async function prepareServiceCaseSignal(env: Env, caseId: number, signal: ServiceCaseSignal): Promise<Prepared<CaseMessage>> {
  let row: { assr_no: string | null; customer_name: string | null; phone: string | null; company_id: number | null } | null;
  try {
    // company-scope: the caller already admitted this case under its own company predicate
    row = await env.DB.prepare(`SELECT assr_no, customer_name, phone, company_id FROM assr_cases WHERE id = ?`)
      .bind(caseId)
      .first<{ assr_no: string | null; customer_name: string | null; phone: string | null; company_id: number | null }>();
  } catch (e) {
    console.error(`[assr.connect-signal] ${signal} not read:`, (e as Error).message);
    return { send: null, unread: "The case could not be read" };
  }
  const phone = normalizePhone(row?.phone ?? null);
  const assrNo = String(row?.assr_no ?? "").trim();
  if (!phone || !assrNo) return { send: null, unread: null };
  const companyId = row?.company_id ?? null;
  if (await demoCompanyCheck(env, companyId) === "demo") return { send: null, unread: null };
  return { send: { contact: buildServiceCaseSignal(phone, String(row?.customer_name ?? ""), assrNo, AUTOMATION_OF[signal]), companyId }, unread: null };
}

export const postServiceCaseSignal = (env: Env, m: CaseMessage) =>
  postConnectContact(env, m.contact, m.companyId, { expectTrigger: false });

/** Tell Houzs Connect that a Service Case leg was done or the case was closed, so
 *  the customer's conversation moves stage. Sends the customer nothing, never
 *  throws, and does nothing without Connect or a usable phone. Each signal is recorded; one that
 *  got no answer is tried again by the 30-minute job, and the newest stage of a case replaces the older one. */
export async function signalServiceCase(env: Env, caseId: number, signal: ServiceCaseSignal): Promise<void> {
  if (!isConnectConfigured(env)) return;
  try {
    const prepared = await prepareServiceCaseSignal(env, caseId, signal);
    const outcome = await firstSignalTry(
      isSupabaseConfigured(env) ? getSupabaseService(env) : null,
      { key: `service_case:${caseId}`, companyId: prepared.send?.companyId ?? null, params: { kind: "service_case", caseId, signal } },
      prepared,
      (m) => postServiceCaseSignal(env, m),
    );
    if (outcome && outcome.result !== "sent") console.error(`[assr.connect-signal] ${signal} failed (case ${caseId}): ${outcome.reason}`);
  } catch (e) {
    console.error(`[assr.connect-signal] ${signal} failed:`, (e as Error).message);
  }
}
