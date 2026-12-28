import { Hono } from "hono";
import type { Env } from "../types";

/**
 * /api/mcp/brief — the "unsubscribe" link inside brief and alert mails sent
 * before they moved into the app. It changes nothing: it says where to go now.
 */
export const mcpBriefPublic = new Hono<{ Bindings: Env }>();
mcpBriefPublic.use("*", async (c, next) => {
  c.set("generatedPage", true);
  await next();
});

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>No more emails</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;background:#f3f4f6;margin:0;padding:32px 16px"><div style="max-width:440px;margin:0 auto;background:#fff;border-radius:8px;padding:24px">
<h2 style="margin-top:0">These emails have stopped.</h2><p style="color:#4b5563">The morning brief and alerts now show in the ERP app. To change them, open AI Connector in the menu.</p></div></body></html>`;

const page = (): Response =>
  new Response(PAGE, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });

mcpBriefPublic.get("/unsubscribe/:token", () => page());
mcpBriefPublic.post("/unsubscribe/:token", () => page());
