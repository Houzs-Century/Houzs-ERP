// Same-origin API proxy — forwards /api/* to the backend Worker.
//
// Why this exists (2026-07-09):
//   The frontend used to call the Worker directly at its *.workers.dev
//   origin. Some Malaysian mobile carriers intermittently block or fail to
//   resolve *.workers.dev, which surfaced as field staff (drivers) getting
//   "Network error — the server took too long to respond" on the login
//   screen while the Worker was perfectly healthy. Routing API calls
//   through the app's own origin (erp.houzscentury.com) sidesteps that
//   entirely — the phone only ever talks to one domain, and the Pages→
//   Worker hop happens inside Cloudflare's network.
//
//   A Worker custom domain (api.houzscentury.com) would also solve this,
//   but houzscentury.com's DNS zone is not hosted in this Cloudflare
//   account, so custom domains can't attach (wrangler error 10082 — and
//   note: putting `routes` in wrangler.toml implicitly DISABLES the
//   workers.dev endpoint, which briefly took prod down on 2026-07-09;
//   don't retry that without onboarding the zone first).
//
// Routing precedence: this /api/[[path]].ts is more specific than the root
// [[path]].ts SPA catch-all, so API requests land here first. The service
// worker deliberately does not intercept /api/* (see public/sw.js).
//
// The workers.dev URL keeps serving as before — older cached bundles that
// still call it directly continue to work.

import { reviewAddress, serveWithReview, type ReviewBinding } from "../_lib/review-route";

interface PagesContext {
  request: Request;
  env: { API_ORIGIN?: string; STORE_REVIEW_COPY_EMAIL?: string; REVIEW_APP?: ReviewBinding };
}

const DEFAULT_API_ORIGIN = "https://autocount-sync-api.houzs-erp.workers.dev";

/* Told to the page meter, for reads only: the Worker's own count (`app`) lacks its start-up and the work after its
   last database answer. The answer goes on as it came when the time cannot be added. */
function withEdgeTime(response: Response, ms: number): Response {
  try {
    const timed = new Response(response.body, response);
    timed.headers.append("Server-Timing", `edge;dur=${ms}`);
    return timed;
  } catch {
    return response;
  }
}

export const onRequest = async ({ request, env }: PagesContext): Promise<Response> => {
  const url = new URL(request.url);
  // X-Forwarded-Host: the address the person used (erp.houzscentury.com /
  // erp.2990shome.com). The AI Connector's OAuth issuer and links must name it,
  // and the Worker only ever sees its own workers.dev host. The Worker believes
  // it for company hosts only (backend routes/mcp.ts publicOrigin).
  const stamped = (fwd: Request): Request => {
    fwd.headers.set("X-Forwarded-Host", url.host);
    const visitor = request.headers.get("CF-Connecting-IP");
    if (visitor) fwd.headers.set("X-Houzs-Client-IP", visitor);
    else fwd.headers.delete("X-Houzs-Client-IP");
    return fwd;
  };
  const toProduction = async (): Promise<Response> => {
    // API_ORIGIN Pages env var overrides the target (e.g. point a preview
    // project at the staging Worker) — unset means production.
    const origin = env.API_ORIGIN || DEFAULT_API_ORIGIN;
    // Forward the request verbatim (method, headers, streamed body). fetch()
    // sets the Host header from the upstream URL. Responses stream back.
    const sentAt = Date.now();
    const response = await fetch(stamped(new Request(`${origin}${url.pathname}${url.search}`, request)));
    return request.method === "GET" ? withEdgeTime(response, Date.now() - sentAt) : response;
  };
  const address = reviewAddress(env.STORE_REVIEW_COPY_EMAIL);
  if (!address) return toProduction();
  const copy = env.REVIEW_APP;
  return serveWithReview(request, address, copy ? (r) => copy.fetch(stamped(new Request(r))) : null, toProduction);
};
