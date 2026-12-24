import { Hono } from "hono";
import type { User } from "@supabase/supabase-js";
import type { Env } from "../../types";
import type { Env as ScmEnv, Variables } from "../../scm/env";
import branding from "../../routes/branding";
import { deliveryOrdersMfg } from "../../scm/routes/delivery-orders-mfg";
import { deliveryOrderItemPhotos } from "../../scm/routes/delivery-order-item-photos";
import { fabricTracking } from "../../scm/routes/fabric-tracking";
import { staff } from "../../scm/routes/staff";
import { SCM_SYSTEM_STAFF_ID } from "../../scm/middleware/auth";
import { getSupabaseService } from "../../db/supabase";
import { publicUrl } from "../email";
import { deliveryOrderPdf, PdfReadError, type PdfReader } from "../mcp-pdf";
import { DO_JOBS } from "./deliveries";
import type { ThreeplUser } from "./session";
import { str, type Db } from "./db";

export type DoPdfOutcome = { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; status: 404 | 500; error: string };

const DO_PATH = "/api/scm/delivery-orders-mfg";

function erpReads(env: Env, companyId: number, companyCode: string): PdfReader {
  const sb = getSupabaseService(env);
  const erp = new Hono<{ Bindings: ScmEnv; Variables: Variables }>();
  erp.use("*", async (c, next) => {
    c.set("supabase", sb);
    c.set("user", { id: SCM_SYSTEM_STAFF_ID } as User);
    c.set("houzsUser", { id: 0, permissions: ["scm.so.view_all"] });
    c.set("companyId", companyId);
    c.set("companyCode", companyCode);
    c.set("allowedCompanyIds", [companyId]);
    await next();
  });
  erp.route("/api/branding", branding);
  erp.route("/api/scm/staff", staff);
  erp.route("/api/scm/fabric-tracking", fabricTracking);
  for (const reads of [deliveryOrderItemPhotos, deliveryOrdersMfg]) erp.route(DO_PATH, reads);

  const origin = new URL(publicUrl(env, "/", companyCode)).origin;
  const get = async (path: string) => erp.request(origin + path, undefined, env);
  const json = async <T>(path: string): Promise<T> => {
    const res = await get(path);
    if (!res.ok) throw new PdfReadError(res.status, `${path.split("?")[0]} answered ${res.status}`, "3pl-portal");
    return res.json();
  };
  return {
    origin,
    json,
    doScanToken: async () => null,
    bytes: async (path) => {
      const res = await get(path);
      return { status: res.status, contentType: res.headers.get("content-type") ?? "", companyCode: res.headers.get("x-company-code"), body: new Uint8Array(await res.arrayBuffer()) };
    },
    asset: async (path) => {
      const res = await fetch(origin + path);
      if (!res.ok) throw new Error(`${path} answered ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}

/** The ERP's Delivery Order print, for a DO on this 3PL's own fleet only, read without sight of costs and without the scan QR, which changes a DO with no sign-in. */
export async function deliveryOrderForThreepl(env: Env, db: Db, who: ThreeplUser, key: string): Promise<DoPdfOutcome> {
  const own = await db.query(DO_JOBS, [who.threeplId, who.companyId]);
  if (!own.some((d) => str(d.key) === key)) return { ok: false, status: 404, error: "Delivery not found." };
  try {
    const code = str((await db.query("SELECT code FROM companies WHERE id = $1", [who.companyId]))[0]?.code).toUpperCase();
    if (!code) throw new Error(`no code for company ${who.companyId}`);
    const pdf = await deliveryOrderPdf(erpReads(env, who.companyId, code), key);
    return { ok: true, bytes: pdf.bytes };
  } catch (e) {
    console.error("[threepl] DO print failed:", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return { ok: false, status: 500, error: "The Delivery Order could not be made. Try again." };
  }
}
