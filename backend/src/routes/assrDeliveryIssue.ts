import type { Context } from "hono";
import type { Env } from "../types";
import type { CreateAssrInput } from "../services/assr";
import { getSupabaseService } from "../db/supabase";
import {
  createCaseForDeliveryIssue, deliveryIssueCaseDraft, deliveryIssuePhotoKey, reportedOnLabel,
} from "../scm/lib/delivery-issue";
import { podPhotoResponse } from "../scm/routes/delivery-pod-context";

/* A service case opened from the delivery crew's report (owner 2026-12-16: the
   office checks the filled form first, and only Create Case opens the case).
   The route REGISTRATIONS stay in routes/assr.ts, behind the same create gate,
   so the path + gate stay visible to the route-capability generator. */

type Ctx = Context<{ Bindings: Env }>;

const NOT_FOUND = { error: "not_found", reason: "This delivery report could not be found." } as const;
const isReportId = (id: string): boolean => /^[0-9a-f-]{36}$/i.test(id);

export async function reportCaseDraftRoute(c: Ctx): Promise<Response> {
  const id = c.req.param("issueId") ?? "";
  if (!isReportId(id)) return c.json(NOT_FOUND, 404);
  const r = await deliveryIssueCaseDraft(getSupabaseService(c.env), c, id);
  return r.ok ? c.json({ draft: r.draft }) : c.json({ error: r.error, reason: r.reason }, r.status);
}

export async function reportPhotoRoute(c: Ctx): Promise<Response> {
  const id = c.req.param("issueId") ?? "";
  if (!isReportId(id)) return c.json(NOT_FOUND, 404);
  const r = await deliveryIssuePhotoKey(getSupabaseService(c.env), c, id, Number(c.req.param("n")));
  if (!r.ok) return c.json({ error: r.error, reason: r.reason }, r.status);
  const obj = await c.env.POD_BUCKET.get(r.key);
  if (!obj) return c.json({ error: "not_found", reason: "The photo file is missing from storage." }, 404);
  return podPhotoResponse(obj);
}

/** POST /api/assr with a `delivery_issue_id`, once the form passed the same
 *  checks as any new case. */
export async function createCaseFromReport(
  c: Ctx, issueId: string, form: CreateAssrInput, actorUserId: number | null,
): Promise<Response> {
  if (!isReportId(issueId)) return c.json(NOT_FOUND, 404);
  const r = await createCaseForDeliveryIssue(getSupabaseService(c.env), c, issueId, form, actorUserId);
  return r.ok
    ? c.json({ id: r.caseId, assr_no: r.assrNo, issue: r.issue }, 201)
    : c.json({ error: r.error, reason: r.reason }, r.status);
}

/** The delivery a case was opened from, for the case page's header. Null for a
 *  case opened any other way. */
export async function caseOpenedFrom(env: Env, caseId: number): Promise<{ opened_from: string | null }> {
  try {
    // company-scope: the caller's company and row scope on this case are proved by the route before this reads the report linked to it.
    const row = await env.DB.prepare(
      `SELECT delivery_order_id, do_number, leg FROM scm.delivery_issues WHERE assr_case_id = ? LIMIT 1`,
    ).bind(caseId).first<{ delivery_order_id: string | null; do_number: string | null; leg: string | null }>();
    return { opened_from: row ? reportedOnLabel(row) : null };
  } catch {
    return { opened_from: null };
  }
}
