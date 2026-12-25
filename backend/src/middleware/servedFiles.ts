import type { MiddlewareHandler } from "hono";
import type { Env } from "../types";
import { isScriptType } from "../lib/served-file";

declare module "hono" {
  interface ContextVariableMap {
    generatedPage?: boolean;
  }
}

/**
 * A stored or relayed file whose type a browser would run as a page goes out as
 * a sandboxed download. A page the Worker builds itself sets `generatedPage`.
 */
export const servedFiles: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  await next();
  const res = c.res;
  if (c.get("generatedPage") || !isScriptType(res.headers.get("Content-Type"))) return;
  const headers = new Headers(res.headers);
  const name = /;\s*filename.*$/i.exec(headers.get("Content-Disposition") ?? "")?.[0] ?? "";
  headers.set("Content-Type", "application/octet-stream");
  headers.set("Content-Disposition", `attachment${name}`);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
  c.res = undefined;
  c.res = new Response(res.body, { status: res.status, headers });
};
