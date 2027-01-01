import type { Env } from "../types";
import { doorOf, headersOf, provisionalCase, type KeptCall } from "../lib/kept-calls";
import { openFile, type HeldItem, type PutBackResult } from "../lib/system-upgrade-held";
import { upgradeStore } from "../lib/system-upgrade";

/** The ERP itself, called from inside: past the maintenance gate, and the answer is waited for. */
export type SendInside = (request: Request, env: Env) => Promise<Response>;

const realCase = (code: string, provisional: number): string => upgradeStore(code, ["case-numbers", provisional].join("/"));

export const LINK_TABLES = { survey: "assr_survey_tokens", "customer-page": "case_track_tokens", "supplier-page": "assr_supplier_tokens" } as const;

async function linkWasGiven(env: Env, call: KeptCall): Promise<boolean> {
  if (call.door !== "survey" && call.door !== "customer-page" && call.door !== "supplier-page") return true;
  const row = await env.DB.prepare(`SELECT 1 AS given FROM ${LINK_TABLES[call.door]} WHERE token = ? LIMIT 1`).bind(call.link).first();
  return row !== null;
}

/** Puts one kept call in as if it arrived now, with the time it really arrived, and reads the real result. */
export async function applyKeptCall(env: Env, code: string, send: SendInside, call: KeptCall, item: HeldItem): Promise<PutBackResult> {
  if (!(await linkWasGiven(env, call))) {
    console.warn(`[held-calls] dropped one call to ${call.door}: its link was never given out`);
    return { finished: true };
  }
  const url = new URL(call.path, "https://erp.internal");
  const provisional = provisionalCase(call.path);
  if (provisional !== null) {
    const known = await env.POD_BUCKET.get(realCase(code, provisional));
    if (!known) return { finished: false, why: "The service case of this file is not in the system yet. Put the service case in first.", retry: false };
    url.searchParams.set("case_id", await known.text());
  }
  const res = await send(new Request(url, {
    method: call.method, headers: headersOf(call, env),
    body: call.file ? openFile(env, code, item.id, call.file.parts) : call.body,
    ...(call.file ? { duplex: "half" } : {}),
  } as RequestInit), { ...env, KEPT_ARRIVED_AT: item.at });
  const text = await res.text();
  const body = res.headers.get("Content-Type")?.includes("json") ? JSON.parse(text) as Record<string, unknown> | null : null;
  const result = doorOf(call).result({ status: res.status, body: body ?? {} }, call);
  if (result.finished && call.door === "form-case" && call.provisional !== null) {
    if (typeof body?.id !== "number") return { finished: false, why: "The service case number was not given back. Look first if the case is in already.", retry: false };
    await env.POD_BUCKET.put(realCase(code, call.provisional), String(body.id));
  }
  return result;
}
