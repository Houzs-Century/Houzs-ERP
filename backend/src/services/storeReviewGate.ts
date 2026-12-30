import type { MiddlewareHandler } from "hono";
import type { Env } from "../types";
import { demoCompanyCode } from "./demoCompany";
import { MCP_TOKEN_PREFIX } from "./mcp-store";
import { storedTokenPair } from "./storedToken";
import { STORE_REVIEW_ROLE } from "./storeReviewRole";

export { STORE_REVIEW_ROLE };

/**
 * The app-store review account (named by the STORE_REVIEW_EMAIL Worker setting)
 * is deny-by-default: it may call what is listed here and nothing else. Its
 * password is handed to strangers, and much of the ERP (drivers, helpers,
 * lorries, GPS, announcements) is shared by all companies, so the demo company
 * alone does not isolate it. `:num` is digits; any other `:x` is one path segment.
 *
 * The account-removal request is listed because the handler answers it and
 * stores nothing. The Sales Order, service case and calendar reads are of
 * invented demo records, also held to the demo company by storeReviewDemoOnly.
 * The order number is spelled out: `:x` there would also open the other reads
 * under /mfg-sales-orders/.
 */
export const STORE_REVIEW_ALLOWED: readonly string[] = [
  "GET /api/auth/status",
  "POST /api/auth/login",
  "GET /api/auth/me",
  "POST /api/auth/logout",
  "POST /api/auth/forgot-password",
  "GET /api/auth/invite/:token",
  "POST /api/auth/accept-invite",
  "GET /api/auth/reset/:token",
  "POST /api/auth/reset/:token",
  "GET /api/companies",
  "GET /api/it-support/account-removal",
  "POST /api/it-support/account-removal",

  "GET /api/scm/delivery-planning",
  "GET /api/scm/delivery-planning/:docNo/lines",
  "GET /api/scm/delivery-planning/do/:doRef/pod",
  "GET /api/scm/delivery-planning/delivery-issues",
  "PATCH /api/scm/delivery-orders-mfg/:id/status",
  "PATCH /api/scm/delivery-orders-mfg/:id/arrival",
  "GET /api/scm/delivery-orders-mfg/:id/pod-photo/:n",
  "POST /api/scm/delivery-orders-mfg/:id/delivery-issue",

  "GET /api/scm/delivery-jobs/progress",
  "GET /api/scm/delivery-jobs/:sourceType/:sourceId/:leg",
  "POST /api/scm/delivery-jobs/:sourceType/:sourceId/:leg/depart",
  "POST /api/scm/delivery-jobs/:sourceType/:sourceId/:leg/arrive",
  "POST /api/scm/delivery-jobs/:sourceType/:sourceId/:leg/complete",
  "POST /api/scm/delivery-jobs/:sourceType/:sourceId/:leg/add-photos",
  "POST /api/scm/delivery-jobs/:sourceType/:sourceId/:leg/issue",
  "GET /api/scm/delivery-jobs/:sourceType/:sourceId/:leg/photo/:n",
  "GET /api/scm/delivery-jobs/stop-photos",
  "GET /api/scm/delivery-jobs/stop-photos/:session",
  "POST /api/scm/delivery-jobs/stop-photos/:session/discard",

  "POST /api/scm/slips/init",
  "POST /api/scm/slips/:session/upload",
  "POST /api/scm/slips/:session/confirm",
  "GET /api/scm/slips/field-photos",
  "GET /api/scm/slips/field-photos/:session/image",
  "POST /api/scm/slips/field-photos/:session/discard",

  "GET /api/scm/trips",
  "POST /api/scm/trips/:id/location",

  "GET /api/attendance/me",
  "POST /api/attendance/punch",
  "GET /api/attendance/me/photo/:id",
  "GET /api/attendance/me/pay",
  "GET /api/attendance/me/payslip/:period",
  "GET /api/attendance/ot",
  "GET /api/attendance/punch-fix",
  "GET /api/attendance/leave",

  "GET /api/scm/mfg-sales-orders",
  "GET /api/scm/mfg-sales-orders/DEMO-SO-1",
  "GET /api/scm/mfg-sales-orders/DEMO-SO-1/payments",
  "GET /api/assr",
  "GET /api/assr/:num",
  "GET /api/projects/calendar/events",
];

const DEMO_READ_PREFIXES = ["/api/scm/mfg-sales-orders", "/api/assr", "/api/projects/calendar/events"];

const ALLOWED = STORE_REVIEW_ALLOWED.map((entry) => {
  const [method, path] = entry.split(" ");
  return { method, re: new RegExp(`^${path.replace(/:num/g, "\\d+").replace(/:[A-Za-z]+/g, "[^/]+")}$`) };
});

/** The signed-in user, as the session has it. */
export type ReviewPrincipal = { email: string | null; role_name: string | null };

/** Route groups mounted ahead of the sign-in middleware in index.ts. Every other
 *  path is refused by that middleware, on the user it has verified. */
export const PRE_AUTH_PREFIXES = [
  "/api/auth",
  "/api/mcp",
  "/api/survey",
  "/api/track",
  "/api/portal",
  "/api/supplier-portal",
  "/api/threepl",
  "/api/mail-center/inbound",
  "/api/sync",
  "/api/pos",
  "/api/pos-device",
  "/api/assr-form-intake",
  "/api/delivery-sheet",
  "/api/chat-callback",
  "/api/public",
];

/** The product pictures of scm/routes/public-images.ts, also mounted ahead of it. */
const PRE_AUTH_PICTURES = [
  /^\/api\/scm\/product-models\/[^/]+\/photo\/[^/]+$/,
  /^\/api\/scm\/categories\/[^/]+\/hero-blob$/,
  /^\/api\/scm\/maintenance-config\/sofa-compartments\/[^/]+\/photo\/[^/]+$/,
];

export function isPreAuthPath(path: string): boolean {
  return (
    !path.startsWith("/api/") ||
    PRE_AUTH_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`)) ||
    PRE_AUTH_PICTURES.some((re) => re.test(path))
  );
}

export const STORE_REVIEW_MESSAGE = "The demo account cannot open or change this.";

export function storeReviewEmail(env: Pick<Env, "STORE_REVIEW_EMAIL">): string | null {
  return String(env.STORE_REVIEW_EMAIL ?? "").trim().toLowerCase() || null;
}

export function isStoreReviewEmail(env: Pick<Env, "STORE_REVIEW_EMAIL">, email: string | null | undefined): boolean {
  const named = storeReviewEmail(env);
  return named !== null && String(email ?? "").trim().toLowerCase() === named;
}

export function isStoreReviewAccount(env: Pick<Env, "STORE_REVIEW_EMAIL">, who: ReviewPrincipal): boolean {
  return who.role_name === STORE_REVIEW_ROLE || isStoreReviewEmail(env, who.email);
}

export function storeReviewAllows(method: string, path: string): boolean {
  const verb = method === "HEAD" ? "GET" : method;
  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return ALLOWED.some((a) => a.method === verb && a.re.test(clean));
}

/** `who` is the signed-in user, read from the session by the caller. */
export function storeReviewRefusal(
  env: Pick<Env, "STORE_REVIEW_EMAIL">,
  who: ReviewPrincipal | null,
  method: string,
  path: string,
): { status: 403; body: { error: string; code: string } } | null {
  if (!who || !isStoreReviewAccount(env, who) || storeReviewAllows(method, path)) return null;
  return { status: 403, body: { error: STORE_REVIEW_MESSAGE, code: "store_review_scope" } };
}

const CACHE_MS = 60_000;
const CACHE_MAX = 2000;
const userByToken = new Map<string, { at: number; who: ReviewPrincipal }>();

async function sha256Hex(value: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function userBehindToken(env: Env, token: string): Promise<ReviewPrincipal | null> {
  const [key, raw] = await storedTokenPair(token);
  const hit = userByToken.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.who;
  const row = token.startsWith(MCP_TOKEN_PREFIX)
    ? await env.DB.prepare(
        "SELECT u.email AS email, r.name AS role_name FROM mcp_tokens t JOIN users u ON u.id = t.user_id LEFT JOIN roles r ON r.id = u.role_id WHERE t.access_hash = ?",
      )
        .bind(await sha256Hex(token))
        .first<ReviewPrincipal>()
    : await env.DB.prepare(
        "SELECT u.email AS email, r.name AS role_name FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN roles r ON r.id = u.role_id WHERE s.token IN (?, ?)",
      )
        .bind(key, raw)
        .first<ReviewPrincipal>();
  if (!row) return null;
  if (userByToken.size >= CACHE_MAX) userByToken.clear();
  userByToken.set(key, { at: Date.now(), who: row });
  return row;
}

/**
 * Registered ahead of every mount in index.ts, so the route groups that sit
 * before the sign-in middleware are held too. It looks up the account only for
 * those: `middleware/auth.ts` applies the same refusal to the user it has
 * verified, usually without a database read.
 *
 * Without the setting it reads nothing; the role is then held by
 * `middleware/auth.ts` and `requireAuthed` (routes/auth.ts).
 */
export const storeReviewGate: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (storeReviewEmail(c.env) === null || !isPreAuthPath(c.req.path) || storeReviewAllows(c.req.method, c.req.path)) return next();
  const token = /^Bearer\s+(.+)$/i.exec(c.req.header("Authorization") ?? "")?.[1]?.trim();
  if (!token) return next();
  let who: ReviewPrincipal | null;
  try {
    who = await userBehindToken(c.env, token);
  } catch (e) {
    console.error("[store-review] account lookup failed:", (e as Error).message);
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    return c.json({ error: "Could not check this request just now. Try again." }, 503);
  }
  const refused = storeReviewRefusal(c.env, who, c.req.method, c.req.path);
  if (refused) return c.json(refused.body, refused.status);
  return next();
};

/**
 * Behind companyContext in index.ts. A demo read is served only while the review
 * account's companies are the demo company and nothing else; anything else,
 * including a company list that could not be read, is refused.
 */
export const storeReviewDemoOnly: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const user = c.get("user") as unknown as ReviewPrincipal | undefined;
  if (!user || !isStoreReviewAccount(c.env, user)) return next();
  const path = c.req.path;
  if (!DEMO_READ_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) return next();
  const code = demoCompanyCode(c.env);
  const allowed = c.get("allowedCompanyIds");
  if (code && c.get("companyCode")?.toUpperCase() === code && allowed?.length === 1 && allowed[0] === c.get("companyId")) return next();
  return c.json({ error: STORE_REVIEW_MESSAGE, code: "store_review_scope" }, 403);
};
