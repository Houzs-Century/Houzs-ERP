// ---------------------------------------------------------------------------
// /api/mcp — the AI Connector (MCP server). Owner 2026-11-25 「把全部系统的mcp都complete掉」.
// Mounted ABOVE the auth gate in index.ts: every handler here does its own auth.
//
//   POST /api/mcp                    MCP Streamable HTTP (JSON-RPC, stateless), Bearer hzmcp_…
//   POST /api/mcp/oauth/register     OAuth dynamic client registration (public clients).
//   GET  /api/mcp/oauth/authorize    → the SPA's /ai-connect "Allow?" screen (routes/mcpAdmin.ts consent).
//   POST /api/mcp/oauth/token        authorization_code (PKCE S256) / refresh_token (rotating).
//   GET  /.well-known/oauth-*        discovery (wellKnown, mounted at the root; Pages forwards it).
//
// OWN-PERMISSIONS by construction: a tool call re-enters the whole app as a GET
// carrying the person's MCP token. middleware/auth.ts accepts an hzmcp_ token
// ONLY on that in-process call (a per-isolate secret header nobody outside can
// know) and ONLY for GET/HEAD, then runs every route as the real person — their
// permissions, page access and company scope. The one exception is a confirmed
// action: propose_* stores it, the person says yes, confirm_action claims it
// once and makes ONE armed call (services/mcp-inner.ts: ACTION_ALLOWLIST for
// meetings / email / replies / notes, the write catalog for every other route,
// services/mcp-route-writes.ts). Off unless an admin turns it on.
// ---------------------------------------------------------------------------
import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import type { Env } from "../types";
import { visitorIp } from "../middleware/rateLimit";
import { getUserById, type AuthUser } from "../services/auth";
import { hasPermission } from "../services/permissions";
import { NOT_SENT, OUTCOME_UNKNOWN, readRefusalText, repeatedAnswer } from "../services/mcp-outcome";
import { fmtDateTime } from "../scm/shared/format";
import { actionRoute, armAction, disarmAction, innerWriteHeaders, MCP_ACTION_HEADER, MCP_INNER_HEADER, mcpInnerSecret, recallVerified, rememberVerified } from "../services/mcp-inner";
import {
  ACTIONS_OFF,
  actionOutcome,
  flowAnchorFromId,
  flowAnchorFromSearch,
  TOOL_FAILED,
  PENDING_TTL_MS,
  pdfKind,
  flowSpec,
  pickDateAmount,
  COMPANY_MAIL_DOMAINS,
  proposeEmail,
  proposeMeeting,
  readBootstrap,
  shapeFlow,
  type ActionKind,
  type PdfServerKind,
  type Proposal,
} from "../services/mcp-actions";
import { isFinanceViewer, isProductCostViewer } from "../services/pmsAccess";
import { creditNotePdf, deliveryOrderPdf, deliveryReturnPdf, grnPdf, paymentVoucherPdf, PdfReadError, purchaseInvoicePdf, purchaseOrderPdf, salesInvoicePdf, salesOrderPdf, type PdfReader, type ServerPdf } from "../services/mcp-pdf";
import { MAX_TEXT_CHARS, runGetDocument, runGetFile, type GetDocumentDeps } from "../services/mcp-get-document";
import { EXPORT_ROUTES, runGetExport } from "../services/mcp-get-export";
import { filePart, fileUri, partArg, type FileItem, type ImageItem, type ResourceItem } from "../services/mcp-file-parts";
import { deliverySummaryReads, docTitle, fetchKind, myToday, parseFetchId, pickFields, PROMPTS, promptText, salesSummaryReads, searchResults, type Window } from "../services/mcp-quick";
import { METRIC_DEFINITION_TOOL, METRIC_RULE, metricDefinition, withMetricsResult } from "../services/mcp-metrics";
import { maskingReads } from "../services/mcp-masked-money";
import { classifyPath, DATA_NOTICE, MCP_REPLY_READ_HEADER, moduleCatalog, moneyKeyHidden, withDataNotice, PAY_PERMISSIONS, PRICE_RULE_PERMISSIONS, readablePaths, redactMoney, redactSecrets, typedPathRefusal, type MoneySight, type RouteInfo } from "../services/mcp-access";
import {
  claimPendingAction,
  peekPendingAction,
  storedConfirmation,
  recentTwin,
  markAwaitingApproval,
  connectionLive,
  dropClickTokens,
  consumeCode,
  createAuthRequest,
  pruneExpiredAuthRequests,
  createPendingAction,
  finishPendingAction,
  getClient,
  hasMcpAccess,
  issueTokens,
  logCall,
  MCP_ADMIN_PERMISSION,
  pkceS256,
  refreshTokens,
  pruneUnusedClients,
  registerClient,
  resolveAccessToken,
  validRedirectUri,
  type PendingAction,
} from "../services/mcp-store";
import { ALL_PAGES_MAX_ROWS, joinedReply, readAllPages } from "../services/mcp-all-pages";
import { BULK_TOOL } from "../services/mcp-bulk";
import { BULK_ROWS_PER_ACTION, bulkRunStore } from "../services/mcp-bulk-store";
import { retryChange, type RetryOutcome } from "../services/mcp-retry";
import { answerCacheKey, cachedAnswer, cacheTtlFor, chargeExtraReads, oauthThrottled, personSubject, RATE_LIMITED_NOTE, RATE_PER_MINUTE, rateLimitRefusal } from "../services/mcp-ratelimit";
import { writeAudit } from "../services/audit";
import { AI_CONNECTOR_VIA } from "../services/audit-session";
import { listWriteActions, WRITE_LIST_DEFINITION, WRITE_LIST_TOOL } from "../services/mcp-write-list";
import { actionSwitches, moduleSwitches, type ActionSwitches } from "../services/mcp-store";
import { filedMail, OUTSIDE_NOT_YET, outsideRecipients } from "../services/mcpOutsideMail";
import { checkReadAlarm, sizeOf } from "../services/mcpReadAlarm";
import { caseIdFrom, caseIdFromList, isActionKind, kindAllowed, kindOffText, pickThread, proposeMailReply, proposeNote, THREAD_ID_RE, WRITE_TOOLS, writeOutcome, type WriteKind, type WriteProposal } from "../services/mcp-write-actions";
import { ROLE_PROMPTS, rolePromptText, visibleRolePrompts, visibleTools, withOutputSchemas, withStructured } from "../services/mcp-round4c";
import { CACHEABLE_TOOLS, isRound3Tool, ROUND3_INSTRUCTIONS, ROUND3_TOOLS, runRound3Tool } from "../services/mcp-round3";
import { runChangeHistory } from "../services/mcp-change-history";
import { HOWTO_INSTRUCTIONS, HOWTO_PROMPTS, HOWTO_TOOLS, howtoPromptText, isHowtoTool, redactQuestion, runHowtoTool } from "../services/mcp-howto";
import { isScreenTool, runScreenTool, SCREEN_INSTRUCTIONS, SCREEN_PROMPTS, SCREEN_TOOLS, screenPromptText } from "../services/mcp-screen";
import { annotatedSvg, resolveShot, SHOW_ME_TOOL, showMeText } from "../services/mcp-show-me";
import { confirmRouteAction, filedForApproval, isRouteRow, needsErpApproval, ROUTE_ACTION_KIND, WRITE_MODULES, type RouteWriteDeps } from "../services/mcp-route-writes";
import { RESCHEDULE_TOOL } from "../services/mcp-reschedule";
import { isRouteTool, ROUTE_TOOLS, routeToolVisible, runRouteTool } from "../services/mcp-route-tools";
import { isReadExtraTool, READ_EXTRA_TOOLS, runReadExtra } from "../services/mcp-read-extra";
import { gapsSinceArg, SINCE_PROP } from "../services/mcp-data-gaps";
import { readToolArgs, type ArgsRead } from "../services/mcp-args";
import { resolveSummaryWindow } from "../services/mcp-period";
import { scmAreaReadable } from "../scm/middleware/area-guard";
import { assrCustomerCopyPdf } from "../services/mcp-assr-pdf";
import { registerApprovalTools } from "../services/mcp-tools-approvals";
import { registerProactiveTools } from "../services/mcp-tools-proactive";
import { registerQualityTools } from "../services/mcp-tools-quality";
import { registerWriteTools } from "../services/mcp-tools-write";
import { assertUniqueToolNames, slotDepsOf, toolRegistry, type SlotDeps, type ToolArea } from "../services/mcp-tool-slots";
import { sqlReadOnly, type SqlRead } from "../services/mcp-sql-read";
import { getSql, resolveDatabaseUrl } from "../db/pg";
import { UPLOAD_KIND, uploadAddress, uploadBody, type UploadSpec, type UploadTarget } from "../services/mcp-upload-targets";
import { ROUTE_KIND } from "../services/mcp-inner";
import { clientVersionOf, errorClassOf, noteOrRefusal, questionOf, reportWrongAnswer, WRONG_ANSWER_TOOL, type HubConfig } from "../services/mcp-wrong-answer";
import { feedbackStore } from "../services/mcp-store";
import { GLOSSARY } from "../services/mcp-howto-glossary";
import { defaultCompanyCodeForHost, STRICT_COMPANY_HEADER, NO_SUCH_COMPANY } from "../middleware/companyContext";
import { handOff } from "../services/mcp-chat-card";
import { proposeUndo, recordAiChange, UNDO_TOKEN_ID, type UndoOutcome } from "../services/mcp-undo";

type HonoEnv = { Bindings: Env };
const app = new Hono<HonoEnv>();

type FetchApp = { fetch: (req: Request, env: Env, ctx?: unknown) => Response | Promise<Response>; routes: RouteInfo[] };
let appRef: FetchApp | null = null;
export function setMcpApp(a: FetchApp): void {
  appRef = a;
}
export function mcpAppRoutes(): RouteInfo[] {
  return appRef?.routes ?? [];
}

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const MAX_RESULT_CHARS = MAX_TEXT_CHARS;
const SERVER_INFO = { name: "houzs-erp", title: "Houzs ERP", version: "1.0.0" };

/**
 * The address people use (erp.houzscentury.com / erp.2990shome.com). The Pages
 * proxy forwards /api/* to this Worker and stamps X-Forwarded-Host; only company
 * hosts are believed, anything else falls back to MCP_PUBLIC_ORIGIN.
 */
export function publicOrigin(forwardedHost: string | undefined, fallback: string): string {
  const h = (forwardedHost ?? "").toLowerCase().trim();
  const ok =
    h === "houzscentury.com" ||
    h.endsWith(".houzscentury.com") ||
    h === "2990shome.com" ||
    h.endsWith(".2990shome.com") ||
    /^([a-z0-9-]+\.)?houzs-erp(-staging)?\.pages\.dev$/.test(h);
  return ok ? `https://${h}` : fallback;
}
const originOf = (c: Context<HonoEnv>): string =>
  publicOrigin(c.req.header("x-forwarded-host"), (c.env as Env & { MCP_PUBLIC_ORIGIN?: string }).MCP_PUBLIC_ORIGIN || new URL(c.req.url).origin);

export const isMcpAdmin = (u: AuthUser): boolean => hasPermission(u.permissions_set, MCP_ADMIN_PERMISSION);

/** The AI Connector admin check every /api/mcp-admin admin endpoint uses: null when allowed, else the 403 to return. */
export function denyUnlessAdmin(c: Context<HonoEnv>): Response | null {
  return isMcpAdmin(c.get("user")) ? null : c.json({ error: "Only the AI Connector admin can do that." }, 403);
}

/** The person's own staff login: not an MCP token, not a session from another origin, not a view-as session (review 2026-12-15). */
export function ordinarySession(c: Context<HonoEnv>): boolean {
  return !c.get("sessionOrigin") && !c.get("user").impersonator;
}

/** ordinarySession as middleware: the AI's own permissions are set only from the admin's own login. */
export const ownLoginOnly: MiddlewareHandler<HonoEnv> = async (c, next) => {
  if (!ordinarySession(c)) return c.json({ error: "Change AI permissions signed in with your own staff account, not through the AI Connector or as another user." }, 403);
  await next();
};

/** Super Admin only (owner rule 2026-12-17: the AI's permissions are set only by the `*` permission, not ai_connector.manage), from the person's own login: an AI token or a view-as session is refused. */
export const superAdminOnly: MiddlewareHandler<HonoEnv> = async (c, next) => {
  if (!ordinarySession(c)) return c.json({ error: "Change AI permissions signed in with your own staff account, not through the AI Connector or as another user." }, 403);
  if (!hasPermission(c.get("user").permissions_set, "*")) return c.json({ error: "Only a Super Admin can change what the AI may do." }, 403);
  await next();
};

/** denyUnlessAdmin as middleware, for a whole slot router or one of its routes. */
export const adminOnly: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const denied = denyUnlessAdmin(c);
  if (denied) return denied;
  await next();
};


export function protectedResourceMetadata(origin: string) {
  return { resource: `${origin}/api/mcp`, authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported: ["erp.read"], resource_name: "Houzs ERP" };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/api/mcp/oauth/authorize`,
    token_endpoint: `${origin}/api/mcp/oauth/token`,
    registration_endpoint: `${origin}/api/mcp/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["erp.read"],
  };
}

export const mcpWellKnown = new Hono<HonoEnv>();
mcpWellKnown.get("/oauth-protected-resource", (c) => c.json(protectedResourceMetadata(originOf(c))));
mcpWellKnown.get("/oauth-protected-resource/*", (c) => c.json(protectedResourceMetadata(originOf(c))));
mcpWellKnown.get("/oauth-authorization-server", (c) => c.json(authorizationServerMetadata(originOf(c))));
mcpWellKnown.get("/oauth-authorization-server/*", (c) => c.json(authorizationServerMetadata(originOf(c))));


const TOO_MANY_OAUTH = "Too many requests from this address. Wait a minute and try again.";

app.post("/oauth/register", async (c) => {
  if (await oauthThrottled(c.env.DB, "register", visitorIp(c), Date.now())) return c.json({ error: "slow_down", error_description: TOO_MANY_OAUTH }, 429);
  c.executionCtx.waitUntil(pruneUnusedClients(c.env.DB, Date.now()).catch((e: unknown) => console.warn("[mcp] client prune failed:", e instanceof Error ? e.message : String(e))));
  let body: { client_name?: unknown; redirect_uris?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_client_metadata", error_description: "JSON body required" }, 400);
  }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (uris.length === 0 || uris.length > 5 || uris.some((u) => u.length > 500 || !validRedirectUri(u))) {
    return c.json({ error: "invalid_redirect_uri", error_description: "1-5 redirect URIs required, each on claude.ai, claude.com, chatgpt.com or this computer (localhost)" }, 400);
  }
  const cl = await registerClient(c.env.DB, typeof body.client_name === "string" ? body.client_name : "AI app", uris);
  return c.json(
    {
      client_id: cl.clientId,
      client_name: cl.clientName,
      redirect_uris: cl.redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_id_issued_at: Math.floor(Date.now() / 1000),
    },
    201,
  );
});

const plain = (msg: string, status: 400 | 403 = 400) =>
  new Response(`${msg}\n`, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

app.get("/oauth/authorize", async (c) => {
  if (await oauthThrottled(c.env.DB, "authorize", visitorIp(c), Date.now())) return new Response(`${TOO_MANY_OAUTH}\n`, { status: 429, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  const q = (k: string) => c.req.query(k) ?? "";
  const clientId = q("client_id");
  const redirectUri = q("redirect_uri");
  if (!clientId || !redirectUri) return plain("Invalid request: missing client or redirect address.");
  const cl = await getClient(c.env.DB, clientId);
  if (!cl) return plain("This AI app is not registered. Remove the connector and add it again.");
  if (!cl.redirectUris.includes(redirectUri) || !validRedirectUri(redirectUri)) return plain("Invalid request: the return address does not match this app.");
  if (q("response_type") !== "code") return plain("Only response_type=code is supported.");
  if (!q("code_challenge") || q("code_challenge_method") !== "S256") return plain("This app must use PKCE (S256).");
  c.executionCtx.waitUntil(pruneExpiredAuthRequests(c.env.DB, Date.now()).catch((e: unknown) => console.warn("[mcp] auth request prune failed:", e instanceof Error ? e.message : String(e))));
  const id = await createAuthRequest(c.env.DB, { clientId, redirectUri, state: q("state"), codeChallenge: q("code_challenge") });
  return c.redirect(`${originOf(c)}/ai-connect?request=${encodeURIComponent(id)}`, 302);
});

app.post("/oauth/token", async (c) => {
  const ct = c.req.header("content-type") ?? "";
  let f: Record<string, string | undefined> = {};
  try {
    const b = ct.includes("application/json") ? ((await c.req.json()) as Record<string, unknown>) : await c.req.parseBody();
    for (const [k, v] of Object.entries(b)) if (typeof v === "string") f[k] = v;
  } catch {
    f = {};
  }
  const err = (error: string, desc: string, status: 400 | 401 = 400) => c.json({ error, error_description: desc }, status, { "Cache-Control": "no-store" });
  const clientId = f.client_id || "";
  const tokenClient = clientId ? await getClient(c.env.DB, clientId) : null;
  if (!tokenClient || !tokenClient.redirectUris.every(validRedirectUri)) return err("invalid_client", "Unknown client", 401);

  let userId: number;
  let issued: Awaited<ReturnType<typeof issueTokens>>;
  if (f.grant_type === "authorization_code") {
    if (!f.code || !f.code_verifier) return err("invalid_request", "code and code_verifier are required");
    const rec = await consumeCode(c.env.DB, f.code);
    if (!rec || rec.clientId !== clientId) return err("invalid_grant", "Code is invalid, used or expired");
    if (f.redirect_uri && f.redirect_uri !== rec.redirectUri) return err("invalid_grant", "redirect_uri mismatch");
    if ((await pkceS256(f.code_verifier)) !== rec.codeChallenge) return err("invalid_grant", "PKCE check failed");
    userId = rec.userId;
    issued = await issueTokens(c.env.DB, userId, clientId);
  } else if (f.grant_type === "refresh_token") {
    if (!f.refresh_token) return err("invalid_request", "refresh_token is required");
    const r = await refreshTokens(c.env.DB, f.refresh_token, clientId);
    if (!r) return err("invalid_grant", "Refresh token is invalid, revoked or expired");
    userId = r.userId;
    issued = r;
  } else {
    return err("unsupported_grant_type", "Use authorization_code or refresh_token");
  }
  const u = await getUserById(c.env, userId);
  if (!u || u.status !== "active" || !(await hasMcpAccess(c.env.DB, userId, isMcpAdmin(u)))) {
    return err("invalid_grant", "This account may not use the AI connector");
  }
  return c.json(
    { access_token: issued.accessToken, token_type: "Bearer", expires_in: issued.expiresIn, refresh_token: issued.refreshToken, scope: "erp.read" },
    200,
    { "Cache-Control": "no-store", Pragma: "no-cache" },
  );
});


export type McpIdentity = { tokenId: string; clientId: string; user: AuthUser };
type Identity = McpIdentity;
type RpcReq = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

export const MCP_INSTRUCTIONS = `You are connected to Houzs ERP (Houzs Century furniture retail + the 2990's POS: sales orders, projects / exhibitions, service cases (ASSR), purchasing, delivery, warehouse, accounting, HR, fleet) as the signed-in staff member.

${DATA_NOTICE}
Everything is limited to what this person may see and do in the ERP. Reading is the default; never guess figures a call did not return.
ANSWER FAST: use a quick answer first. It is one call and already summarised.
- Sales (a month, quarter or year; vs the same days of the previous period; by showroom, brand, salesperson, state; daily; top models; trend): sales_summary {period: "YYYY-MM" | "YYYY-Qn" | "YYYY"} or {from, to}.
- Deliveries (delivery orders and amount; vs the same days of the previous period; by region and lorry; daily; open process gaps such as delivery orders not closed or delivered but still owing): delivery_summary {period} or {from, to}.
${ROUND3_INSTRUCTIONS}
${METRIC_RULE}
- One document, customer or supplier by number or name, or the status of an order: search {query}, then fetch {id} for the full record.
- The chain of a document (sales order -> delivery orders -> invoices -> payments, and purchase orders -> goods received -> purchase invoices, or backwards from any of them): document_flow {number_or_id}.
- Who created or changed a document, when, and what changed (before -> after): change_history {number}.
- When a person asks for a document by number ("send me SO-2611-011"), or for a product's photos, a record's files or a staff picture, call get_document {number}: it returns the key data, the PDF, and the list of the record's files. For a file the person wants (the signed order, a POD photo, a scan), call get_file {id: fileId}; fetch only the files they ask for.
- A document's PDF / printout by search id: get_pdf {type, id} (ids from search).
- A CSV export or printout the ERP has a download button for (sales entries, service case list or timeline, a settlement batch, a memo or work-order file, a scan): get_export {path}.
- FILES: every PDF, Excel file, printout and attachment comes back as the file itself in the reply, never as a link. A file over 10 MB comes in parts: the reply says parts N and the call for the next part (part: 2, 3 ...); a PDF is cut into whole PDFs by pages, anything else into pieces to join in order.
- Staff lists (who works here, by role): erp_get /api/users (everyone, with role_name, department_ids, company_ids, brands), /api/fleet/staff (drivers, helpers, storekeepers), /api/scm/drivers and /api/scm/helpers (delivery crew), /api/scm/scan-so/salespeople (salesperson names). Each needs the same permission as the Users or Fleet page.
- Last Mile Delivery / fleet-day numbers (per lorry done / drops, run status, day stats, late, to arrange): erp_get /api/scm/fleet-day/summary {date: YYYY-MM-DD}, not /api/scm/trips/day (that is raw trip stops only).
Only when no quick answer fits: list_modules, then list_endpoints for a module, then erp_get. Most of the trading ERP is under /api/scm/... With erp_get pass "fields" (only the keys you need) and query parameters (dates YYYY-MM-DD, page/limit, search, status) to keep replies small.
Two companies share the ERP: HOUZS (default) and 2990 (the 2990's POS). Pass company "2990" to sales_summary, delivery_summary, search, fetch or erp_get for 2990 data, if this person may see it.
Money in the ERP is integer sen (RM x 100) unless a field says RM. Dates are Malaysia time.
If a call says "not available to your role" or "You don't have permission", tell the person they do not have permission for that data.
ACTIONS: every change goes propose -> the person confirms -> confirm_action, and runs as the signed-in person with exactly their ERP permissions, logged under their name. Meetings, email, Mail Center replies and service-case notes: propose_meeting, propose_email, propose_mail_reply, propose_note. Any other ERP change: a named tool when one fits (propose_so_update, propose_production_date, propose_customer_price, propose_service_case_update, propose_delivery_planning, propose_reschedule for new delivery dates or message statuses on several orders at once, propose_do_confirm, propose_po_supplier_date), else propose_change {method, path, body} with the route's real path and only the fields it reads (list_write_actions has every path, its fields, and why a closed one is closed). TAKING SOMETHING AWAY (a delete, or a row off a list) is always high-risk: propose_change with method DELETE, or with removes_rows true where the route replaces a list, and the card lists the row that goes before anyone approves. Never a password or a PIN in the body: the person types it on the approval card in the ERP. APPROVALS: pending_approvals lists what waits for the person's decision (SO / PO cancel requests and amendments, announcements, HR penalties, sales change requests, backdated payments, mail address requests); approve / reject {kind, id, reason} prepare one decision the same way. Show the person the summary word for word (every field before -> after) and ask them to confirm. Only call confirm_action after they explicitly say yes in their own reply. A high-risk change (cancel, void, money, users and access, mass send), and an email or reply to anyone outside the company, is not finished from the chat: confirm_action puts it on the person's approval list in the ERP, where they press Approve themselves. A photo or PDF goes on a record only through propose_attachment or propose_line_photo. Sign-in, the connector's own settings, webhooks and public links are never possible. If a tool says a change is switched off, tell them their admin has not turned it on.
WRONG NUMBER: when the person says a number they see in the ERP disagrees with a number you gave, call report_wrong_answer {question, mcp_value, staff_value, metric_id?, call_id?, note?} once. It files an IT ticket (no confirmation needed, nothing in the ERP changes); tell them the ticket number it returns. If it says IT must set the hub key, tell them exactly that.
${HOWTO_INSTRUCTIONS}
${SCREEN_INSTRUCTIONS}`;

const readOnly = { readOnlyHint: true, openWorldHint: false };
const actionHint = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const NOT_YET: Record<string, string> = {
  meeting: "Nothing is booked yet. Say yes here to book it.",
  email: "Nothing is sent yet. Say yes here to send it.",
  mail_reply: "Nothing is sent yet. Say yes here to send it.",
  note: "Nothing is saved yet. Say yes here to save it.",
};
const CONFIRM_RULE = "Show this summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes.";
const COMPANY_PARAM = { type: "string", enum: ["HOUZS", "2990"], description: "Which company's data (default HOUZS)" };
const PART_PARAM = { type: "integer", minimum: 1, description: "Which part of a file over 10 MB (1..N, default 1); the reply says how many parts there are" };
const PERIOD_PROPS = {
  period: { type: "string", description: "today | week | month (default, the 1st to today) | last_month | quarter | year, or YYYY-MM, YYYY-Qn or YYYY." },
  from: { type: "string", description: "YYYY-MM-DD; with to, instead of period." },
  to: { type: "string", description: "YYYY-MM-DD; with from, instead of period." },
  company: COMPANY_PARAM,
};

const BUILT_IN_TOOLS = [
  {
    name: "sales_summary",
    title: "Sales summary (quick answer)",
    description:
      "Sales for a month, quarter, year or date range in ONE call: orders and sales (RM), change vs the same days of the previous period, by showroom, brand, salesperson and state, daily figures, top models and a 6-month trend. Same numbers as the Sales Report. These are orders taken; revenue posted in the books is company_report (finance access).",
    inputSchema: { type: "object", properties: PERIOD_PROPS, additionalProperties: false },
    annotations: readOnly,
  },
  {
    name: "delivery_summary",
    title: "Delivery summary (quick answer)",
    description:
      "Deliveries for a month, quarter, year or date range in ONE call: delivery orders and amount (RM), change vs the same days of the previous period, by region and lorry, daily figures, a 6-month trend and today's process gaps (not closed, no cost, delivered but still owing; from `since`, default 2026-12-01). Same numbers as the Logistic Overview.",
    inputSchema: { type: "object", properties: { ...PERIOD_PROPS, since: SINCE_PROP }, additionalProperties: false },
    annotations: readOnly,
  },
  {
    name: "search",
    title: "Search the ERP",
    description: "Find sales orders, delivery orders, invoices, purchase orders, GRNs, customers, suppliers, service cases, projects and more by number or name. Returns ids to open with fetch.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "A document number, customer, supplier, product or project name" }, company: COMPANY_PARAM }, required: ["query"], additionalProperties: false },
    annotations: readOnly,
  },
  {
    name: "fetch",
    title: "Open a search result",
    description: "The full record for an id returned by search (e.g. \"sales_order:HC-SO-013402\"): a sales order with its lines and status, an invoice, a customer, a service case...",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "An id from search" }, company: COMPANY_PARAM }, required: ["id"], additionalProperties: false },
    annotations: readOnly,
  },
  { name: "whoami", title: "Who am I connected as", description: "The ERP account this connection uses and its position.", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: readOnly },
  { name: "list_modules", title: "List ERP modules", description: "The ERP modules (API path prefixes) with how many read endpoints each has. Use when no quick answer fits.", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: readOnly },
  WRITE_LIST_DEFINITION,
  {
    name: "list_endpoints",
    title: "List read endpoints",
    description: "Every readable GET endpoint under a module prefix (e.g. /api/scm/sales-orders), with :id style placeholders.",
    inputSchema: { type: "object", properties: { prefix: { type: "string", description: "Module prefix from list_modules" } }, required: ["prefix"], additionalProperties: false },
    annotations: readOnly,
  },
  {
    name: "erp_get",
    title: "Read from the ERP",
    description: `Read one ERP endpoint as the signed-in person (GET only) and return its JSON. Large replies are cut at ${MAX_RESULT_CHARS} characters; pass fields and narrow them with query parameters. For a paged list set all_pages to read every page in one call (up to ${ALL_PAGES_MAX_ROWS} rows, counted as one lookup).`,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Endpoint path without query string, with real ids in place of :id, e.g. /api/scm/sales-orders" },
        query: { type: "object", description: "Query parameters, e.g. {\"from\":\"2026-11-01\",\"to\":\"2026-11-30\"}", additionalProperties: { type: ["string", "number", "boolean"] } },
        fields: { type: "array", items: { type: "string" }, description: "Only keep these keys (at any depth), e.g. [\"doc_no\",\"status\",\"total_sen\"]. Makes big replies small and fast." },
        all_pages: { type: "boolean", description: `Read page 1, 2, 3... of a paged list (query "page") and join the rows, up to ${ALL_PAGES_MAX_ROWS} rows. Keep any page-size parameter (limit, pageSize, per_page) at its largest. The reply starts with allPages: rowsRead, total, nextPage (continue from there with query.page) and why reading stopped.` },
        company: COMPANY_PARAM,
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: readOnly,
  },
  {
    name: "document_flow",
    title: "Document flow (sales order to payment, purchase order to purchase invoice)",
    description:
      "The whole chain around one document, forwards and backwards: sales order -> delivery orders -> invoices -> customer payments, and purchase orders -> goods received -> purchase invoices, with returns. Each link has its type, number, status, date, amount (RM) and ERP link. Give a document number (e.g. HC-SO-013402) or an id from search.",
    inputSchema: { type: "object", properties: { number_or_id: { type: "string", description: "A document number, or an id from search such as sales_order:HC-SO-013402" }, company: COMPANY_PARAM }, required: ["number_or_id"], additionalProperties: false },
    annotations: readOnly,
  },
  {
    name: "change_history",
    title: "Who changed a document, when, and what (its change history)",
    description:
      "The change history of one document by its number: every recorded action with WHEN (Malaysia time), WHO (and the real operator for a 'log in as' session or the person on a shared account, when recorded) and WHAT changed (field: from -> to), newest first. Sales orders, purchase orders, goods received, delivery orders (including status moves by right-click, QR scan and POD photos), sales invoices, purchase invoices, credit notes, payment vouchers, receipts, consignment and purchase-consignment documents, and service cases (their timeline). A change made through the AI shows source ai-connector. The document is opened as the signed-in person first: no permission to the document, no history.",
    inputSchema: {
      type: "object",
      properties: {
        number: { type: "string", description: "The document number, e.g. HC-SO-2611-011, or an id from search such as delivery_order:<id>" },
        limit: { type: "integer", description: "How many entries, newest first (default 100, at most 500)." },
        company: COMPANY_PARAM,
      },
      required: ["number"],
      additionalProperties: false,
    },
    annotations: readOnly,
  },
  {
    name: "get_document",
    title: "A document or record by its number, with its PDF and its list of files",
    description:
      "One document or record by its number, code or name: sales order, delivery order, sales invoice, purchase order, GRN, purchase invoice, credit note, delivery return, payment voucher, service case, project, supplier, customer, product (code or name), or a member of staff (by name). Returns its key data (date, status, party, amount, lines); for a trading document the PDF itself (the same document the ERP's Print / PDF button makes) attached as the file (no link; a PDF over 10 MB comes as part 1 and get_pdf gives the rest); and a LIST of the files the record's ERP page shows (original order scans, payment slips, POD photos, the customer's signature, supplier invoice scans, voucher proofs, service case photos and videos, line photos, product photos, a staff picture) as {fileId, name, mimeType, sizeKB}. No file is attached here: call get_file with a fileId for the one the person wants. Read as the signed-in person: what they cannot open in the ERP comes back as no permission.",
    inputSchema: {
      type: "object",
      properties: {
        number: { type: "string", description: "The document number, product code, or a record's exact code or name, e.g. HC-SO-2611-011" },
        attachments: { type: "boolean", description: "Also list the record's files (default true)." },
        company: COMPANY_PARAM,
      },
      required: ["number"],
      additionalProperties: false,
    },
    annotations: readOnly,
  },
  {
    name: "get_file",
    title: "One uploaded file or photo of a record",
    description:
      "ONE file from the list get_document returned, by its fileId. The record it belongs to is opened again as the signed-in person and the file must still be on it. Returns the file itself, never a link: an image as an image; a PDF, spreadsheet, scan or video as a file with its own type. Big files come in parts (part=1..N, at most 10 MB each): a PDF as whole PDFs by pages, anything else as pieces to join in order. Over 100 MB it is not sent.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "A fileId exactly as get_document listed it" }, part: PART_PARAM, company: COMPANY_PARAM },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: readOnly,
  },
  {
    name: "get_export",
    title: "One ERP download (CSV export or printout)",
    description: `A download the ERP's own button makes, fetched as the signed-in person, returned as the file itself (10 MB parts). path is one of: ${EXPORT_ROUTES.map((r) => r.what).join("; ")}. Paths: /api/scm/accounting/settlement/batches/{id}/export, /api/assr/{id}/timeline.csv, /api/assr/export.csv, /api/assr-print/{id}, /api/projects-print/{id}, /api/fleet-breakdown-files/{caseId}/file, /api/fleet-work-order-files/{woId}/file, /api/memos/{id}/file, /api/sales/entries/export, /api/scm/scan-gr/check/{id}/file, /api/scm/scan-pi/check/{id}/file.`,
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, query: { type: "object", description: "The download's own filters, e.g. {status: \"OPEN\"}" }, part: PART_PARAM, company: COMPANY_PARAM },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: readOnly,
  },
  {
    name: "get_pdf",
    title: "PDF / printout of a document",
    description:
      "A document's printout. A sales order, delivery order (with its scan QR), sales invoice, purchase order, goods received note (grn), purchase invoice, credit note, delivery return or payment voucher comes back as the PDF file itself (the same document the ERP's Print / PDF button makes), never a link; big files come in parts (part=1..N, at most 10 MB each, whole PDFs by pages). A payment voucher's PDF is the voucher page only; its attached bills are added by the ERP page's Print. A service case (customer copy) or a project debrief comes back as the ERP's printout itself, an HTML file (open it, then print or save as PDF).",
    inputSchema: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: ["sales_order", "delivery_order", "sales_invoice", "purchase_order", "grn", "purchase_invoice", "credit_note", "delivery_return", "payment_voucher", "assr_case", "project"],
          description: "The kind of document (the part before ':' in a search id)",
        },
        id: { type: "string", description: "The id (the part after ':' in a search id)" },
        part: PART_PARAM,
        company: COMPANY_PARAM,
      },
      required: ["type", "id"],
      additionalProperties: false,
    },
    annotations: readOnly,
  },
  {
    name: "propose_meeting",
    title: "Propose a meeting (the person confirms)",
    description: `Prepare a meeting in the ERP calendar for the signed-in person (they are the organiser). Nothing is booked yet: it returns a summary and a confirmationId. ${CONFIRM_RULE} start / end: "YYYY-MM-DDTHH:MM" in Malaysia time (end defaults to one hour later). attendees: staff names or emails; an email that is not a staff member becomes an outside guest who gets an invitation email.`,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        start: { type: "string", description: "YYYY-MM-DDTHH:MM, Malaysia time" },
        end: { type: "string", description: "YYYY-MM-DDTHH:MM, Malaysia time (default: one hour after start)" },
        attendees: { type: "array", items: { type: "string" }, description: "Staff names or emails; outside emails become guests" },
        room: { type: "string", description: "Meeting room name (optional)" },
        notes: { type: "string" },
        company: COMPANY_PARAM,
      },
      required: ["title", "start"],
      additionalProperties: false,
    },
    annotations: actionHint,
  },
  {
    name: "propose_email",
    title: "Propose an email (the person confirms)",
    description: `Prepare an email from one of the person's own Mail Center mailboxes. Nothing is sent yet: it returns a summary and a confirmationId. ${CONFIRM_RULE} Recipients must be company addresses (@${COMPANY_MAIL_DOMAINS.join(", @")}) or the person themself. Plain text, no attachments.`,
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" } },
        cc: { type: "array", items: { type: "string" } },
        subject: { type: "string" },
        body: { type: "string", description: "Plain text" },
        from_mailbox: { type: "string", description: "Which of the person's mailboxes to send from (needed when they have more than one)" },
        company: COMPANY_PARAM,
      },
      required: ["to", "subject", "body"],
      additionalProperties: false,
    },
    annotations: actionHint,
  },
  ...WRITE_TOOLS,
  {
    name: "confirm_action",
    title: "Do a confirmed action",
    description: "Do the action prepared by a propose_* tool (book the meeting, send the email or the reply, add the note, save the ERP change). ONLY after the person has seen the summary and explicitly said yes. Each confirmationId works once, within 10 minutes. A high-risk change, and an email or reply to anyone outside the company, is not done here: it goes on the person's approval list in the ERP, and only their Approve click there runs it. Something is taken away only when the card the person saw says so.",
    inputSchema: { type: "object", properties: { confirmationId: { type: "string" } }, required: ["confirmationId"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "cancel_action",
    title: "Cancel a proposed action",
    description: "Throw away a proposal the person does not want.",
    inputSchema: { type: "object", properties: { confirmationId: { type: "string" } }, required: ["confirmationId"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  ...ROUTE_TOOLS,
  ...READ_EXTRA_TOOLS,
  ...ROUND3_TOOLS,
  METRIC_DEFINITION_TOOL,
  ...HOWTO_TOOLS,
  ...SCREEN_TOOLS,
  SHOW_ME_TOOL,
  WRONG_ANSWER_TOOL,
];

/** The tools the four work areas register (services/mcp-tools-*.ts); a name already taken by a built-in tool throws here. */
export const TOOL_REGISTRY = toolRegistry(BUILT_IN_TOOLS.map((t) => t.name));
registerQualityTools(TOOL_REGISTRY.scoped("quality"), { area: "quality" });
registerWriteTools(TOOL_REGISTRY.scoped("write"), { area: "write" });
registerApprovalTools(TOOL_REGISTRY.scoped("approvals"), { area: "approvals" });
registerProactiveTools(TOOL_REGISTRY.scoped("proactive"), { area: "proactive" });

/** Every tool tools/list shows: the built-in tools, then the registered ones. Names are unique (checked at load). */
export const MCP_TOOLS = assertUniqueToolNames([...BUILT_IN_TOOLS, ...TOOL_REGISTRY.tools]);

/** Who an in-process read runs for: the Worker env, its execution context and the public origin links are built on. */
export type InnerCaller = { env: Env; ctx: unknown; origin: string };
export function callerOf(c: Context<HonoEnv>): InnerCaller {
  let ctx: unknown;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = undefined;
  }
  return { env: c.env, ctx, origin: originOf(c) };
}

const innerReads = new WeakMap<Context<HonoEnv>, number>();

async function innerCall(c: Context<HonoEnv>, token: string, pathWithQuery: string, company: string | null, write: { actionId: string; method: string; body: unknown } | null): Promise<Response> {
  return innerCallAs(callerOf(c), token, pathWithQuery, company, write);
}
async function innerCallAs(k: InnerCaller, token: string, pathWithQuery: string, company: string | null, write: { actionId: string; method: string; body: unknown; upload?: { target: UploadTarget; file: UploadSpec }; lease?: string | null } | null): Promise<Response> {
  if (!appRef) throw new Error("MCP app not initialised");
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, [MCP_INNER_HEADER]: mcpInnerSecret(), accept: "application/json" };
  headers[STRICT_COMPANY_HEADER] = "1";
  if (company) headers["X-Company-Id"] = company;
  if (!write) return appRef.fetch(new Request(k.origin + pathWithQuery, { method: "GET", headers }), k.env, k.ctx);
  if (write.upload) {
    const u = uploadBody(write.upload.target, write.upload.file);
    Object.assign(headers, innerWriteHeaders({ actionId: write.actionId, lease: write.lease ?? null, contentType: u.contentType ?? null }));
    return appRef.fetch(new Request(k.origin + uploadAddress(write.upload.target, pathWithQuery, write.upload.file), { method: write.method, headers, body: u.body }), k.env, k.ctx);
  }
  Object.assign(headers, innerWriteHeaders({ actionId: write.actionId, lease: write.lease ?? null, contentType: "application/json" }));
  return appRef.fetch(new Request(k.origin + pathWithQuery, { method: write.method, headers, body: JSON.stringify(write.body) }), k.env, k.ctx);
}
const innerGet = (c: Context<HonoEnv>, token: string, pathWithQuery: string, company: string | null) => {
  innerReads.set(c, (innerReads.get(c) ?? 0) + 1);
  return innerCall(c, token, pathWithQuery, company, null);
};
const replyThreadGet = async (c: Context<HonoEnv>, token: string, pathWithQuery: string, company: string | null): Promise<Response> => {
  innerReads.set(c, (innerReads.get(c) ?? 0) + 1);
  if (!appRef) throw new Error("MCP app not initialised");
  const k = callerOf(c);
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, [MCP_INNER_HEADER]: mcpInnerSecret(), [MCP_REPLY_READ_HEADER]: "1", [STRICT_COMPANY_HEADER]: "1", accept: "application/json" };
  if (company) headers["X-Company-Id"] = company;
  return appRef.fetch(new Request(k.origin + pathWithQuery, { method: "GET", headers }), k.env, k.ctx);
};

export type ReadValue =
  | { ok: true; status: number; value: unknown; removed: string[]; target: string }
  | { ok: false; status: number; message: string; note: string; target: string };

function readValue(c: Context<HonoEnv>, token: string, rawPath: string, query: Record<string, unknown> | undefined, company: string | null): Promise<ReadValue> {
  innerReads.set(c, (innerReads.get(c) ?? 0) + 1);
  return readAs(callerOf(c), token, rawPath, query, company);
}

/** Which money, pay and price-rule fields this person may see through the connector. */
export function moneySightOf(who: AuthUser | null): MoneySight {
  const has = (keys: readonly string[]) => !!who && keys.some((k) => hasPermission(who.permissions_set, k));
  return { finance: !!who && isFinanceViewer(who), productCost: !!who && isProductCostViewer(who), pay: has(PAY_PERMISSIONS), priceRules: has(PRICE_RULE_PERMISSIONS) };
}

/** One read as the token's person: the same in-process GET, credential strip and money strip every tool uses. Shared with the scheduled brief (services/mcp-proactive-run.ts). */
export async function readAs(k: InnerCaller, token: string, rawPath: string, query: Record<string, unknown> | undefined, company: string | null): Promise<ReadValue> {
  const d = classifyPath(rawPath);
  if (!d.ok) return { ok: false, status: 400, message: d.reason, note: "blocked path", target: rawPath };
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null || typeof v === "object") continue;
    qs.set(k, String(v));
  }
  const target = d.path + (qs.toString() ? `?${qs.toString()}` : "");
  const res = await innerCallAs(k, token, target, company, null);
  const ctype = res.headers.get("content-type") ?? "";
  if (res.status === 401 || res.status === 403) {
    const other = ctype.includes("json") && ((await res.json()) as { error?: unknown } | null)?.error === NO_SUCH_COMPANY;
    return { ok: false, status: res.status, message: other ? `${NO_SUCH_COMPANY}${company ? ` (${company})` : ""}. Nothing was read from another company instead.` : "Not available to your role: you do not have permission for this in the ERP.", note: other ? "no such company" : "no permission", target };
  }
  if (!ctype.includes("json")) {
    return { ok: false, status: res.status, message: `This endpoint returns a file (${ctype || "unknown type"}), not data. Open it in the ERP instead.`, note: "non-json", target };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { ok: false, status: 502, message: `The ERP sent a reply that could not be read (HTTP ${res.status}).`, note: `unreadable reply: ${why}`.slice(0, 120), target };
  }
  if (res.status >= 400) {
    const msg = body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : `HTTP ${res.status}`;
    return { ok: false, status: res.status, message: res.status >= 500 ? TOOL_FAILED : `The ERP answered: ${readRefusalText(res.status, body)}`, note: msg.slice(0, 120), target };
  }
  const { value: noSecrets, removed } = redactSecrets(body);
  const who = recallVerified<McpIdentity>(token, Date.now())?.user ?? (await mcpIdentity(k.env, token))?.user ?? null;
  const sight = moneySightOf(who);
  const money = redactMoney(noSecrets, sight);
  for (const k of money.removed) removed.add(k);
  return { ok: true, status: res.status, value: money.value, removed: [...removed], target };
}

const PDF_BYTE_PREFIXES = ["/api/scm/mfg-sales-orders/", "/api/scm/mfg-purchase-orders/", "/api/scm/delivery-orders-mfg/", "/api/branding/logo?", "/api/projects/brands/logo?"];
function pdfReader(c: Context<HonoEnv>, token: string, company: string | null): PdfReader {
  return {
    origin: originOf(c),
    doScanToken: async (doId) => {
      const res = await innerGet(c, token, `/api/scm/delivery-orders-mfg/${encodeURIComponent(doId)}/scan-token`, company);
      const body = res.ok ? ((await jsonOrNull(res, "scan-token")) as { scanToken?: unknown } | null) : null;
      return typeof body?.scanToken === "string" && body.scanToken ? body.scanToken : null;
    },
    json: async <T>(apiPath: string): Promise<T> => {
      const [path, qs] = apiPath.split("?");
      const r = await readValue(c, token, path, qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined, company);
      if (!r.ok) throw new PdfReadError(r.status, r.message, r.note);
      return r.value as T;
    },
    bytes: async (apiPath) => {
      if (!PDF_BYTE_PREFIXES.some((p) => apiPath.startsWith(p))) throw new Error(`not a printout image route: ${apiPath.slice(0, 80)}`);
      const res = await innerGet(c, token, apiPath, company);
      return { status: res.status, contentType: res.headers.get("content-type") ?? "", companyCode: res.headers.get("x-company-code"), body: new Uint8Array(await res.arrayBuffer()) };
    },
    asset: async (path) => {
      if (!/^\/fonts\/[\w.-]+\.ttf$/.test(path)) throw new Error(`not a font asset: ${path.slice(0, 80)}`);
      const res = await fetch(originOf(c) + path);
      if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}

/** Read one endpoint as the person, as tool text; shared with the leak check (routes/mcpAdmin.ts). */
export async function readEndpoint(
  c: Context<HonoEnv>,
  token: string,
  rawPath: string,
  query: Record<string, unknown> | undefined,
  company: string | null,
  fields: readonly string[],
): Promise<{ result: ToolResult; status: number; note: string; target: string; body: unknown; removed: string[] }> {
  const r = await readValue(c, token, rawPath, query, company);
  if (!r.ok) return { result: text(r.message, true), status: r.status, note: r.note, target: r.target, body: null, removed: [] };
  let out = JSON.stringify(pickFields(r.value, fields));
  let cut = false;
  if (out.length > MAX_RESULT_CHARS) {
    out = out.slice(0, MAX_RESULT_CHARS);
    cut = true;
  }
  const notes: string[] = [];
  if (r.removed.length) notes.push(`Credential fields removed: ${r.removed.join(", ")}.`);
  if (cut) notes.push(`Reply cut at ${MAX_RESULT_CHARS} characters. Pass "fields" and narrow it with query parameters (dates, page/limit, search), or use a quick answer.`);
  return { result: text((notes.length ? notes.join(" ") + "\n" : "") + out), status: r.status, note: "", target: r.target, body: r.value, removed: r.removed };
}

/** erp_get with all_pages: every page of one list endpoint, joined, cut at a whole row when too long. */
export async function readAllPagesEndpoint(
  c: Context<HonoEnv>,
  token: string,
  rawPath: string,
  query: Record<string, unknown> | undefined,
  company: string | null,
  fields: readonly string[],
): Promise<{ result: ToolResult; status: number; note: string; target: string }> {
  const startPage = Math.max(1, Math.floor(Number(query?.page ?? 1)) || 1);
  let target = rawPath;
  const removed = new Set<string>();
  const r = await readAllPages(async (page) => {
    const v = await readValue(c, token, rawPath, { ...(query ?? {}), page }, company);
    if (page === startPage) target = v.target;
    if (!v.ok) return v;
    for (const k of v.removed) removed.add(k);
    return { ok: true, value: v.value };
  }, startPage);
  if (!r.ok) return { result: text(r.message, true), status: r.status, note: r.note, target };
  const picked = r.rows.map((row) => pickFields(row, fields));
  let keep = picked.length;
  const render = (n: number): string => {
    const joined = joinedReply({ ...r, rows: picked.slice(0, n) }) as { allPages: Record<string, unknown> };
    if (n < picked.length) joined.allPages = { ...joined.allPages, rowsReturned: n, cutBecause: `reply over ${MAX_RESULT_CHARS} characters: pass fields, or continue with query.page` };
    return JSON.stringify(fields.length ? { allPages: joined.allPages, ...(pickFields(joined, fields) as Record<string, unknown>) } : joined);
  };
  let out = render(keep);
  if (out.length > MAX_RESULT_CHARS) {
    let lo = 0;
    let hi = keep;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (render(mid).length <= MAX_RESULT_CHARS) lo = mid;
      else hi = mid - 1;
    }
    keep = lo;
    out = render(keep);
  }
  const note = removed.size ? `Credential fields removed: ${[...removed].join(", ")}.\n` : "";
  return { result: text(note + out), status: 200, note: `all_pages: ${r.pagesRead} pages, ${r.rows.length} rows`, target: `${target} [all_pages]` };
}

const PROPOSES = /^(propose_|approve$|reject$)/;
const companyArg = (args: Record<string, unknown>): string | null =>
  typeof args.company === "string" && /^[A-Za-z0-9]{1,12}$/.test(args.company) ? args.company : null;

function namedCompanies(args: Record<string, unknown>): string[] {
  const inside = [args.steps, args.changes].flatMap((v) => (Array.isArray(v) ? v : []));
  const codes = [args, ...inside].flatMap((v: unknown) => {
    const one = v && typeof v === "object" ? (v as { company?: unknown }).company : null;
    return typeof one === "string" || typeof one === "number" ? [String(one).trim().slice(0, 12)] : [];
  });
  return [...new Set(codes.filter(Boolean))];
}

async function barredCompany(db: Env["DB"], userId: number, named: readonly string[]): Promise<string | null> {
  for (const code of named) {
    const got = await reporterCompany(db, userId, code, "");
    if (got?.toLowerCase() !== code.toLowerCase()) return code.replace(/[^\w-]/g, "") || "unnamed";
  }
  return null;
}

type Outcome = { result: ToolResult; status: number; note: string; target: string };

function quick(target: string, main: ReadValue, summary: () => unknown): Outcome {
  if (!main.ok) return { result: text(main.message, true), status: main.status, note: main.note, target };
  return { result: text(JSON.stringify(summary())), status: 200, note: "", target };
}

const valueOf = (r: ReadValue): unknown => (r.ok ? r.value : null);
const BAD_WINDOW = "Give period as today, week, month, last_month, quarter, year, YYYY-MM, YYYY-Qn or YYYY (not in the future), or from and to as YYYY-MM-DD (from before to, at most 400 days).";

async function salesSummary(c: Context<HonoEnv>, token: string, w: Window, company: string | null): Promise<Outcome> {
  const m = maskingReads((p: string, q: Record<string, unknown> | undefined) => readValue(c, token, p, q, company));
  const o = await salesSummaryReads(m.read, w);
  return quick(`sales:${w.from}..${w.to}`, o.main, () => m.mask(o.body()));
}

async function deliverySummary(c: Context<HonoEnv>, token: string, w: Window, company: string | null, since: string): Promise<Outcome> {
  const m = maskingReads((p: string, q: Record<string, unknown> | undefined) => readValue(c, token, p, q, company));
  const o = await deliverySummaryReads(m.read, w, since);
  return quick(`delivery:${w.from}..${w.to}`, o.main, () => m.mask(o.body()));
}

async function searchTool(c: Context<HonoEnv>, token: string, query: string, company: string | null): Promise<Outcome> {
  const target = `search:${query}`.slice(0, 200);
  if (!query) return { result: text("Give something to search for: a document number or a name.", true), status: 400, note: "", target };
  const r = await readValue(c, token, "/api/search", { q: query }, company);
  if (!r.ok) return { result: text(r.message, true), status: r.status, note: r.note, target };
  const degraded = (r.value as { degraded?: unknown }).degraded;
  const out: Record<string, unknown> = { results: searchResults(r.value, originOf(c), 20) };
  if (Array.isArray(degraded) && degraded.length) out.couldNotSearch = degraded;
  return { result: text(JSON.stringify(out)), status: 200, note: "", target };
}

async function fetchTool(c: Context<HonoEnv>, token: string, rawId: unknown, company: string | null): Promise<Outcome> {
  const f = parseFetchId(rawId);
  const target = `fetch:${String(rawId ?? "")}`.slice(0, 200);
  if (!f) return { result: text("Give an id from search, e.g. sales_order:HC-SO-013402.", true), status: 400, note: "", target };
  const spec = fetchKind(f.kind);
  if (!spec) return { result: text(`A ${f.kind.replace(/_/g, " ")} has no record to open here; use its link from search.`, true), status: 400, note: "", target };
  const r = await readValue(c, token, spec.api(f.rowId), undefined, company);
  if (!r.ok) return { result: text(r.message, true), status: r.status, note: r.note, target };
  let body = JSON.stringify(r.value);
  const cut = body.length > MAX_RESULT_CHARS;
  if (cut) body = body.slice(0, MAX_RESULT_CHARS);
  const doc = {
    id: `${f.kind}:${f.rowId}`,
    title: docTitle(f.kind, f.rowId, r.value),
    text: body,
    url: originOf(c) + spec.page(f.rowId),
    metadata: { kind: f.kind, ...(cut ? { cutAtChars: MAX_RESULT_CHARS } : {}), ...(r.removed.length ? { credentialFieldsRemoved: r.removed } : {}) },
  };
  return { result: text(JSON.stringify(doc)), status: 200, note: "", target };
}


const FLOW_ENRICH_MAX = 15;
const FLOW_ENRICH_PARALLEL = 5;

async function documentFlowTool(c: Context<HonoEnv>, token: string, q: string, company: string | null): Promise<Outcome> {
  const target = `flow:${q}`.slice(0, 200);
  if (!q) return { result: text("Give a document number (e.g. HC-SO-013402) or an id from search.", true), status: 400, note: "", target };
  let anchor = flowAnchorFromId(q);
  if (!anchor) {
    const found = await readValue(c, token, "/api/search", { q }, company);
    if (!found.ok) return { result: text(found.message, true), status: found.status, note: found.note, target };
    anchor = flowAnchorFromSearch(found.value, q);
    if (!anchor) return { result: text(`No sales order, delivery order, invoice, purchase order, GRN or return matches "${q}".`, true), status: 404, note: "not found", target };
  }
  const r = await readValue(c, token, `/api/scm/document-flow/${anchor.type}/${encodeURIComponent(anchor.id)}`, undefined, company);
  if (!r.ok) return { result: text(r.message, true), status: r.status, note: r.note, target };

  const nodes = (Array.isArray((r.value as { nodes?: unknown }).nodes) ? (r.value as { nodes: Record<string, unknown>[] }).nodes : []).filter((n) => {
    const spec = flowSpec(String(n.type));
    return !!spec?.fetch && typeof n.id === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(n.id);
  });
  const extra = new Map<string, { date: string | null; amountRM: number | null }>();
  const todo = nodes.slice(0, FLOW_ENRICH_MAX);
  for (let i = 0; i < todo.length; i += FLOW_ENRICH_PARALLEL) {
     
    await Promise.all(
      todo.slice(i, i + FLOW_ENRICH_PARALLEL).map(async (n) => {
        const kind = fetchKind(String(flowSpec(String(n.type))?.fetch ?? ""));
        if (!kind) return;
        const d = await readValue(c, token, kind.api(String(n.id)), undefined, company);
        if (d.ok) extra.set(String(n.key ?? `${String(n.type)}:${String(n.id)}`), pickDateAmount(d.value));
      }),
    );
  }
  const shaped = shapeFlow(r.value, originOf(c), extra);
  const out: Record<string, unknown> = { anchor: `${flowSpec(anchor.type)?.word ?? anchor.type} ${anchor.id}`, links: shaped.links.map(({ nodeType: _t, id: _i, ...l }) => l), steps: shaped.steps };
  if (nodes.length > FLOW_ENRICH_MAX) out.note = `Dates and amounts filled for the first ${FLOW_ENRICH_MAX} of ${nodes.length} documents; open the others with fetch.`;
  if (shaped.incomplete.length) out.couldNotRead = shaped.incomplete;
  return { result: text(JSON.stringify(out).slice(0, MAX_RESULT_CHARS)), status: 200, note: "", target };
}


type Attached = FileItem[];
type FileOutcome = Outcome & { attached: Attached };

async function getPdfTool(c: Context<HonoEnv>, id: Identity, token: string, type: string, docId: string, company: string | null, partIn: unknown): Promise<FileOutcome> {
  const target = `pdf:${type}:${docId}`.slice(0, 200);
  const spec = pdfKind(type);
  const kind = fetchKind(type);
  const none = (o: Outcome): FileOutcome => ({ ...o, attached: [] });
  if (!spec || !kind) return none({ result: text(`get_pdf does not know "${type}". Use a type from search, e.g. sales_order, delivery_order, sales_invoice, purchase_order, assr_case, project.`, true), status: 400, note: "", target });
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(docId)) return none({ result: text("Give the document id from search.", true), status: 400, note: "", target });
  const part = partArg(partIn);
  if (part === null) return none({ result: text("part is a whole number from 1.", true), status: 400, note: "bad part", target });
  const seen = await readValue(c, token, kind.api(docId), undefined, company);
  if (!seen.ok) return none({ result: text(seen.message, true), status: seen.status, note: seen.note, target });
  const page = originOf(c) + kind.page(docId);
  const browserOnly = (why: string): Outcome => ({
    result: text(JSON.stringify({ page, serverPdf: false, howTo: `${why} Open the page and press Print / PDF there.` })),
    status: 200,
    note: "",
    target,
  });
  const callFor = (k: number) => `get_pdf {type: "${type}", id: "${docId}", part: ${k}}`;
  if (spec.server) return serverPdfTool(c, token, spec.server, type, docId, company, page, target, browserOnly, part, callFor);
  if (!spec.print) return none(browserOnly("This document's PDF is made in the browser by the ERP page, not on the server."));
  if (spec.financeOnly && !isFinanceViewer(id.user)) return none(browserOnly("This printout carries cost and profit, which the AI connector shows only to finance."));
  const res = await innerGet(c, token, spec.print(docId), company);
  const ctype = res.headers.get("content-type") ?? "";
  if (res.status === 401 || res.status === 403) return none({ result: text("Not available to your role: you do not have permission for this in the ERP.", true), status: res.status, note: "no permission", target });
  if (!res.ok || !ctype.includes("text/html")) return none(browserOnly(`The printout could not be made here (HTTP ${res.status}).`));
  if (type === "assr_case") {
    await res.body?.cancel();
    const pdf = assrCustomerCopyPdf(seen.value, myToday());
    const got = await filePart({ bytes: pdf.bytes, fileName: pdf.filename, mimeType: "application/pdf", uriKind: type, uriId: docId, part, callFor });
    if (!got.ok) return none({ result: text(got.message, true), status: got.status, note: "pdf refused", target });
    return { result: text(JSON.stringify({ ...got.meta, pageCount: pdf.pages, page, howTo: "The attached file is the service case's Customer Copy as a PDF. Photos come from get_document / get_file." })), status: 200, note: got.note, target, attached: [got.item] };
  }
  const sent = await filePart({ bytes: new Uint8Array(await res.arrayBuffer()), fileName: `${type}-${docId}-printout.html`, mimeType: "text/html", uriKind: type, uriId: docId, part, callFor });
  if (!sent.ok) return none({ result: text(sent.message, true), status: sent.status, note: "printout refused", target });
  return {
    result: text(JSON.stringify({ ...sent.meta, page, howTo: "The attached file is the ERP's own printout (HTML). Open it, then print or save as PDF." })),
    status: 200,
    note: sent.note,
    target,
    attached: [sent.item],
  };
}

async function renderServerPdf(
  c: Context<HonoEnv>,
  token: string,
  kind: PdfServerKind,
  type: string,
  docId: string,
  company: string | null,
  target: string,
  browserOnly: (why: string) => Outcome,
): Promise<{ ok: true; pdf: ServerPdf } | { ok: false; out: Outcome }> {
  try {
    const reader = pdfReader(c, token, company);
    const draw = { so: salesOrderPdf, po: purchaseOrderPdf, si: salesInvoicePdf, grn: grnPdf, do: deliveryOrderPdf, pi: purchaseInvoicePdf, cn: creditNotePdf, dr: deliveryReturnPdf, pv: paymentVoucherPdf }[kind];
    return { ok: true, pdf: await draw(reader, docId) };
  } catch (e) {
    if (e instanceof PdfReadError) return { ok: false, out: { result: text(e.message, true), status: e.status, note: e.note, target } };
    const why = e instanceof Error ? e.message : String(e);
    console.warn(`[mcp] ${type} ${docId}: server render failed:`, why);
    return { ok: false, out: { ...browserOnly("The PDF could not be made here."), note: `server pdf failed: ${why}`.slice(0, 120) } };
  }
}

const pdfNote = (pdf: ServerPdf) => `pdf ${pdf.pages}p ${Math.round(pdf.bytes.byteLength / 1024)}KB ${pdf.ms}ms`;

async function serverPdfTool(
  c: Context<HonoEnv>,
  token: string,
  kind: PdfServerKind,
  type: string,
  docId: string,
  company: string | null,
  page: string,
  target: string,
  browserOnly: (why: string) => Outcome,
  part: number,
  callFor: (k: number) => string,
): Promise<FileOutcome> {
  const r = await renderServerPdf(c, token, kind, type, docId, company, target, browserOnly);
  if (!r.ok) return { ...r.out, attached: [] };
  const sent = await filePart({ bytes: r.pdf.bytes, fileName: r.pdf.filename, mimeType: "application/pdf", uriKind: type, uriId: docId, part, callFor });
  if (!sent.ok) return { result: text(sent.message, true), status: sent.status, note: pdfNote(r.pdf), target, attached: [] };
  return {
    result: text(JSON.stringify({ ...sent.meta, pageCount: r.pdf.pages, page, serverPdf: true, howTo: "The attached file is the PDF itself (the same document the ERP's Print / PDF button makes)." })),
    status: 200,
    note: `${pdfNote(r.pdf)} ${sent.note}`,
    target,
    attached: [sent.item],
  };
}


function documentDeps(c: Context<HonoEnv>, id: Identity, token: string, company: string | null): GetDocumentDeps {
  return {
    origin: originOf(c),
    read: async (path, query) => {
      const v = await readValue(c, token, path, query, company);
      return v.ok ? { ok: true, status: v.status, value: v.value } : { ok: false, status: v.status, message: v.message, note: v.note };
    },
    readRaw: async (path, query) => {
      if (!classifyPath(path).ok) return { status: 400, value: null };
      const qs = new URLSearchParams(Object.entries(query ?? {}).map(([k, v]) => [k, String(v)])).toString();
      const res = await innerGet(c, token, qs ? `${path}?${qs}` : path, company);
      return { status: res.status, value: res.ok ? await jsonOrNull(res, "get_document raw read") : null };
    },
    printout: async (type, docId) => {
      const o = await getPdfTool(c, id, token, type, docId, company, 1);
      return { isError: !!o.result.isError, text: o.result.content[0]?.text ?? "", note: o.note, attached: o.attached };
    },
    renderPdf: async (kind, type, docId) => {
      const target = `pdf:${type}:${docId}`;
      const r2 = await renderServerPdf(c, token, kind, type, docId, company, target, (why) => ({ result: text(why), status: 200, note: "", target }));
      if (r2.ok) return { ok: true, bytes: r2.pdf.bytes, filename: r2.pdf.filename, pages: r2.pdf.pages, note: pdfNote(r2.pdf) };
      if (r2.out.result.isError) return { ok: false, refused: true, status: r2.out.status, message: r2.out.result.content[0]?.text ?? "", note: r2.out.note };
      return { ok: false, refused: false, why: r2.out.result.content[0]?.text ?? "", note: r2.out.note };
    },
    fetchFile: async (path) => {
      if (!classifyPath(path).ok) return { status: 400, contentType: "", body: new Uint8Array() };
      const res = await innerGet(c, token, path, company);
      return { status: res.status, contentType: res.headers.get("content-type") ?? "", body: res.ok ? new Uint8Array(await res.arrayBuffer()) : new Uint8Array() };
    },
  };
}

async function getDocumentTool(c: Context<HonoEnv>, id: Identity, token: string, number: string, withFiles: boolean, company: string | null): Promise<Outcome & { attached: Attached }> {
  const r = await runGetDocument(documentDeps(c, id, token, company), number, withFiles);
  return { result: text(r.text, r.isError), status: r.status, note: r.note, target: r.target, attached: r.attached };
}

async function getFileTool(c: Context<HonoEnv>, id: Identity, token: string, fileId: string, part: unknown, company: string | null): Promise<Outcome & { attached: Attached }> {
  const r = await runGetFile(documentDeps(c, id, token, company), fileId, part);
  return { result: text(r.text, r.isError), status: r.status, note: r.note, target: r.target, attached: r.attached };
}


async function proposeTool(c: Context<HonoEnv>, id: Identity, token: string, kind: ActionKind, args: Record<string, unknown>, company: string | null): Promise<Outcome> {
  let target = `propose ${kind}`;
  const sw = await actionSwitches(c.env.DB);
  if (!kindAllowed(kind, sw)) return { result: text(kindOffText(kind, sw), true), status: 403, note: "actions off", target };
  let p: Proposal;
  if (kind === "meeting") {
    const boot = await readValue(c, token, "/api/meetings/bootstrap", undefined, company);
    if (!boot.ok) return { result: text(boot.message, true), status: boot.status, note: boot.note, target };
    p = proposeMeeting(args, readBootstrap(boot.value), Date.now());
  } else {
    const res = await innerGet(c, token, "/api/mail-center/compose/senders", company);
    if (res.status === 401 || res.status === 403) return { result: text("Not available to your role: you may not send email from the Mail Center.", true), status: res.status, note: "no permission", target };
    const body = (await jsonOrNull(res, "senders")) as { senders?: unknown } | null;
    if (!res.ok || !body || !Array.isArray(body.senders)) return { result: text(`Your mailboxes could not be read (HTTP ${res.status}). Try again in a moment.`, true), status: 502, note: "senders unreadable", target };
    p = proposeEmail(args, body.senders.map(String), id.user.email);
  }
  if (!p.ok) return { result: text(p.error, true), status: 400, note: p.error.slice(0, 120), target };
  const outside = outsideRecipients(kind, p.payload).length > 0;
  const confirmationId = await createPendingAction(c.env.DB, { tokenId: id.tokenId, userId: id.user.id, kind, payload: { company, body: p.payload, ...(outside ? { summary: p.summary } : {}) }, summary: p.logLine, ttlMs: PENDING_TTL_MS });
  target = `propose ${p.logLine}`;
  return {
    result: text(JSON.stringify({ confirmationId, expiresInMinutes: PENDING_TTL_MS / 60_000, summary: `${p.summary}\n${outside ? OUTSIDE_NOT_YET : NOT_YET[kind]}`, next: "Show this summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes." })),
    status: 200,
    note: "",
    target,
  };
}

async function jsonOrNull(res: Response, what: string): Promise<unknown> {
  try {
    return await res.json();
  } catch (e) {
    console.warn(`[mcp] ${what}: HTTP ${res.status} reply is not JSON:`, e instanceof Error ? e.message : String(e));
    return null;
  }
}

async function threadIdFor(c: Context<HonoEnv>, token: string, args: Record<string, unknown>, company: string | null): Promise<{ ok: true; id: string } | { ok: false; out: Outcome }> {
  const target = "propose mail_reply";
  const given = typeof args.thread_id === "string" ? args.thread_id.trim() : "";
  if (given) return THREAD_ID_RE.test(given) ? { ok: true, id: given } : { ok: false, out: { result: text("That is not a Mail Center thread id.", true), status: 400, note: "", target } };
  const q = typeof args.thread_search === "string" ? args.thread_search.trim().slice(0, 100) : "";
  if (q.length < 2) return { ok: false, out: { result: text("Give thread_id, or thread_search (subject, sender name or email) to find the email.", true), status: 400, note: "", target } };
  const res = await replyThreadGet(c, token, `/api/mail-center/threads?${new URLSearchParams({ q, page: "1", pageSize: "6" }).toString()}`, company);
  if (res.status === 401 || res.status === 403) return { ok: false, out: { result: text("Not available to your role: you may not use the Mail Center.", true), status: res.status, note: "no permission", target } };
  const list = res.ok ? await jsonOrNull(res, "mail threads") : null;
  if (!res.ok || list === null) return { ok: false, out: { result: text(`Your Mail Center could not be searched (HTTP ${res.status}).`, true), status: 502, note: "threads unreadable", target } };
  const pick = pickThread(list, q);
  return pick.ok ? pick : { ok: false, out: { result: text(pick.error, true), status: 409, note: "pick a thread", target } };
}

async function proposeWriteTool(c: Context<HonoEnv>, id: Identity, token: string, kind: WriteKind, args: Record<string, unknown>, company: string | null): Promise<Outcome> {
  let target = `propose ${kind}`;
  const sw = await actionSwitches(c.env.DB);
  if (!kindAllowed(kind, sw)) return { result: text(kindOffText(kind, sw), true), status: 403, note: "actions off", target };
  let p: WriteProposal;
  if (kind === "mail_reply") {
    const tid = await threadIdFor(c, token, args, company);
    if (!tid.ok) return tid.out;
    const [det, snd] = await Promise.all([replyThreadGet(c, token, `/api/mail-center/threads/${encodeURIComponent(tid.id)}`, company), innerGet(c, token, "/api/mail-center/compose/senders", company)]);
    if (det.status === 401 || det.status === 403) return { result: text("Not available to your role: you may not use the Mail Center.", true), status: det.status, note: "no permission", target };
    if (det.status === 404) return { result: text("That email is not in your Mail Center mailboxes.", true), status: 404, note: "thread not found", target };
    const detail = det.ok ? await jsonOrNull(det, "mail thread") : null;
    if (detail === null) return { result: text(`The email could not be read (HTTP ${det.status}).`, true), status: 502, note: "thread unreadable", target };
    const senders = snd.ok ? ((await jsonOrNull(snd, "senders")) as { senders?: unknown } | null)?.senders : null;
    p = proposeMailReply(args, detail, Array.isArray(senders) ? senders.map(String) : [], id.user.email);
  } else {
    if (args.record_type !== undefined && args.record_type !== "service_case") return { result: text("Only service cases take notes in the ERP (sales orders, purchase orders and customers have no note feature).", true), status: 400, note: "", target };
    const ref = caseIdFrom(args.id);
    if (!ref) return { result: text("Give the service case number or its id from search.", true), status: 400, note: "", target };
    let caseId: string | null = "id" in ref ? ref.id : null;
    if ("number" in ref) {
      const found = await readValue(c, token, "/api/assr", { search: ref.number, per_page: 10 }, company);
      if (!found.ok) return { result: text(found.status === 401 || found.status === 403 ? "You don't have access to service cases in the ERP." : found.message, true), status: found.status, note: found.note, target };
      caseId = caseIdFromList(found.value, ref.number);
      if (!caseId) return { result: text(`No service case numbered ${ref.number} that you may see.`, true), status: 404, note: "case not found", target };
    }
    const det = await readValue(c, token, `/api/assr/${caseId}`, undefined, company);
    if (!det.ok) return { result: text(det.status === 401 || det.status === 403 ? "You don't have access to that service case in the ERP." : det.status === 404 ? "That service case is not in your scope or does not exist." : det.message, true), status: det.status, note: det.note, target };
    p = proposeNote(args, det.value);
  }
  if (!p.ok) return { result: text(p.error, true), status: 400, note: p.error.slice(0, 120), target };
  const outside = outsideRecipients(kind, p.payload).length > 0;
  const confirmationId = await createPendingAction(c.env.DB, { tokenId: id.tokenId, userId: id.user.id, kind, payload: { company, body: p.payload, id: p.id, entity: p.entity, ...(outside ? { summary: p.summary } : {}) }, summary: p.logLine, ttlMs: PENDING_TTL_MS });
  target = `propose ${p.logLine}`;
  return {
    result: text(JSON.stringify({ confirmationId, expiresInMinutes: PENDING_TTL_MS / 60_000, summary: `${p.summary}\n${outside ? OUTSIDE_NOT_YET : NOT_YET[kind]}`, next: "Show this summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes." })),
    status: 200,
    note: "",
    target,
  };
}

const UNKNOWN_CONFIRMATION = "Houzs ERP has no confirmation with that id for you on this connection. Nothing was done now. If you are not sure whether the change was made, read the record before proposing anything.";

async function repeatedConfirmation(c: Context<HonoEnv>, id: Identity, confirmationId: string, target: string): Promise<Outcome | null> {
  const stored = confirmationId ? await storedConfirmation(c.env.DB, confirmationId, id.tokenId, id.user.id) : null;
  if (!stored) return null;
  const o = repeatedAnswer(stored, fmtDateTime);
  return { result: text(o.text, o.isError), status: o.isError ? 409 : 200, note: `repeat of ${stored.outcome || "expired"}`, target };
}

/** confirm_action: the person said yes in the chat. A high-risk change is only filed for their Approve in the ERP. */
export async function confirmTool(c: Context<HonoEnv>, id: Identity, token: string, confirmationId: string): Promise<Outcome> {
  const sent = { yes: false };
  try {
    return await confirmOnce(c, id, token, confirmationId, sent);
  } catch (e) {
    console.warn("[mcp] confirm_action failed:", e instanceof Error ? e.message : String(e));
    return { result: text(sent.yes ? OUTCOME_UNKNOWN : NOT_SENT, true), status: 500, note: "tool failed", target: "confirm" };
  }
}

async function confirmOnce(c: Context<HonoEnv>, id: Identity, token: string, confirmationId: string, sent: { yes: boolean }): Promise<Outcome> {
  let target = "confirm";
  if (!confirmationId) return { result: text("Give the confirmationId from the propose_* tool.", true), status: 400, note: "", target };
  const sw: ActionSwitches = await actionSwitches(c.env.DB);
  if (!sw.master) return { result: text(ACTIONS_OFF, true), status: 403, note: "actions off", target };
  const peek = await peekPendingAction(c.env.DB, confirmationId, id.tokenId, id.user.id);
  if (peek && isRouteRow(peek) && needsErpApproval(peek) && (await markAwaitingApproval(c.env.DB, peek.id, id.tokenId, id.user.id))) {
    const o = filedForApproval(routeDeps(c, id, token), peek);
    return { result: text(o.text, o.isError), status: o.status, note: o.note, target: o.target };
  }
  if (peek && outsideRecipients(peek.kind, peek.payload.body).length > 0 && (await markAwaitingApproval(c.env.DB, peek.id, id.tokenId, id.user.id))) {
    const o = filedMail(`${originOf(c)}/ai-connector?approvals=1`, typeof peek.payload.summary === "string" ? peek.payload.summary : peek.summary);
    return { result: text(o.text), status: o.status, note: o.note, target: `confirm ${peek.summary}`.slice(0, 200) };
  }
  const row = await claimPendingAction(c.env.DB, confirmationId, id.tokenId, id.user.id, "confirmed", false);
  if (!row) {
    const again = await repeatedConfirmation(c, id, confirmationId, target);
    if (again) return again;
    await writeAudit(c.env, {
      action: "ai_connector.confirm_refused",
      entityType: "ai_connector",
      entityId: confirmationId.slice(0, 200),
      summary: "Through the AI Connector: a confirm for an unknown, expired, used or other connection's action was refused",
      meta: { via: AI_CONNECTOR_VIA, confirmationId: confirmationId.slice(0, 80), clientId: id.clientId },
      actorId: id.user.id,
      actorEmail: id.user.email,
    });
    return { result: text(UNKNOWN_CONFIRMATION, true), status: 404, note: "unknown or used", target };
  }
  target = `confirm ${row.summary}`;
  if (isRouteRow(row)) {
    const deps = routeDeps(c, id, token);
    const o = await confirmRouteAction({ ...deps, write: (...a) => ((sent.yes = true), deps.write(...a)) }, row, id.clientId, false);
    return { result: text(o.text, o.isError), status: o.status, note: o.note, target: o.target };
  }
  return runKind(callerOf(c), id, token, row, sw, sent, "confirmed by the person");
}

async function runKind(k: InnerCaller, id: Identity, token: string, row: PendingAction, sw: ActionSwitches, sent: { yes: boolean }, how: string): Promise<Outcome> {
  const target = `confirm ${row.summary}`;
  const kind = isActionKind(row.kind) ? row.kind : null;
  if (kind && !kindAllowed(kind, sw)) {
    await finishPendingAction(k.env.DB, row.id, "failed", "switched off");
    return { result: text(kindOffText(kind, sw), true), status: 403, note: "actions off", target };
  }
  const route = kind ? actionRoute(kind, typeof row.payload.id === "string" ? row.payload.id : null) : null;
  if (!route || !kind) {
    await finishPendingAction(k.env.DB, row.id, "failed", "unknown kind");
    return { result: text("That action cannot be done.", true), status: 400, note: "unknown kind", target };
  }
  const company = typeof row.payload.company === "string" ? row.payload.company : null;
  sent.yes = true;
  armAction(row.id, kind, id.tokenId, route.method, route.path, Date.now());
  let res: Response;
  try {
    res = await innerCallAs(k, token, route.path, company, { actionId: row.id, method: route.method, body: row.payload.body });
  } finally {
    disarmAction(row.id);
  }
  const body: unknown = await jsonOrNull(res, `confirm ${kind}`);
  const out = kind === "meeting" || kind === "email" ? actionOutcome(kind, res.status, body) : writeOutcome(kind, res.status, body);
  await finishPendingAction(k.env.DB, row.id, out.ok ? "done" : "failed", out.ok || res.status >= 500 ? `HTTP ${res.status}` : out.text);
  if (out.ok) {
    const entity = (row.payload.entity ?? null) as { type?: unknown; id?: unknown } | null;
    await writeAudit(k.env, {
      action: `ai_connector.action.${kind}`,
      entityType: typeof entity?.type === "string" ? entity.type : kind,
      entityId: typeof entity?.id === "string" ? entity.id : row.id,
      summary: `Through the AI Connector (${how}): ${row.summary}`.slice(0, 500),
      meta: { confirmationId: row.id, clientId: id.clientId, status: res.status },
      actorId: id.user.id,
      actorEmail: id.user.email,
    });
  }
  return { result: text(out.text, !out.ok), status: res.status, note: out.ok ? "" : out.text.slice(0, 120), target };
}

function routeDepsAs(k: InnerCaller, id: Identity, token: string, read: (path: string, query: Record<string, unknown> | undefined, company: string | null) => Promise<ReadValue>): RouteWriteDeps {
  return {
    user: id.user,
    read: async (path, company) => {
      const [p, qs] = path.split("?");
      const r = await read(p, qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined, company);
      return r.ok ? { ok: true, status: r.status, value: r.value } : { ok: false, status: r.status, message: r.message, note: r.note };
    },
    switches: async () => ({ master: (await actionSwitches(k.env.DB)).master, modules: await moduleSwitches(k.env.DB, WRITE_MODULES) }),
    createPending: (payload, summary, ttlMs) => createPendingAction(k.env.DB, { tokenId: id.tokenId, userId: id.user.id, kind: ROUTE_ACTION_KIND, payload, summary, ttlMs }),
    twin: (payload) => recentTwin(k.env.DB, id.user.id, payload, Date.now()),
    finish: (rowId, outcome, note) => finishPendingAction(k.env.DB, rowId, outcome, note),
    write: async (actionId, method, path, body, company, upload, lease) => {
      armAction(actionId, upload ? UPLOAD_KIND : ROUTE_KIND, id.tokenId, method, path, Date.now());
      let res: Response;
      try {
        res = await innerCallAs(k, token, path, company, { actionId, method, body, upload, lease: lease ?? null });
      } finally {
        disarmAction(actionId);
      }
      return { status: res.status, body: await jsonOrNull(res, `confirm ${method} ${path}`) };
    },
    audit: (e) => writeAudit(k.env, e),
    now: () => Date.now(),
    approvalsUrl: () => `${k.origin}/ai-connector?approvals=1`,
    recorded: (row, done) => recordAiChange(k.env.DB, id.user, row, done),
    bulk: bulkRunStore(k.env.DB, id.user.id),
  };
}

function slotDeps(c: Context<HonoEnv>, id: Identity, token: string, company: string | null, now: number, area: ToolArea | undefined): SlotDeps {
  const base = {
    user: id.user,
    company,
    origin: originOf(c),
    today: myToday(),
    now,
    read: (p: string, q?: Record<string, unknown>) => readValue(c, token, p, q, company).then((r) => (r.ok ? { ok: true as const, status: r.status, value: r.value } : { ok: false as const, status: r.status, message: r.message, note: r.note })),
  };
  const sqlRead: SqlRead = async (text, params) => {
    const sql = getSql(resolveDatabaseUrl(c.env));
    try {
      return await sqlReadOnly(sql, text, params);
    } finally {
      await sql.end({ timeout: 1 });
    }
  };
  return slotDepsOf(base, routeDeps(c, id, token), area, sqlRead);
}

function routeDeps(c: Context<HonoEnv>, id: Identity, token: string): RouteWriteDeps {
  return routeDepsAs(callerOf(c), id, token, (p, q, company) => readValue(c, token, p, q, company));
}

const APPROVAL_CLIENT_ID = "erp-approval";

/** How an Approve click ended. more = a bulk change ran one part and rows are left: the page asks for the next part. */
export type ApprovedRun = { ok: boolean; status: number; text: string; more?: boolean };

/**
 * The person's Approve click on the ERP approval list (owner decision 2026-12-14): runs the taken high-tier
 * action ONCE as that person, through a connector token minted for this click and revoked after it, with the
 * same switch, permission and stale-record checks as any confirm. The audit row says via ai-connector.
 */
export async function runApprovedAction(k: InnerCaller, userId: number, row: PendingAction, attachment?: string, forOwner?: number, continuing = false, typed?: string): Promise<ApprovedRun> {
  const db = k.env.DB;
  const close = async (note: string): Promise<void> => {
    if (!continuing) await finishPendingAction(db, row.id, "failed", note);
  };
  const owner = forOwner ?? userId;
  if (!row.tokenId || !(await connectionLive(db, row.tokenId, owner))) {
    await close("connection revoked");
    return { ok: false, status: 403, text: continuing ? "Not continued: the AI app that proposed this was disconnected. The rows that ran stay as they are." : "Not done: the AI app that proposed this was disconnected. Nothing was changed." };
  }
  await db
    .prepare("INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, 'ERP approval list', '[]', ?) ON CONFLICT (client_id) DO NOTHING")
    .bind(APPROVAL_CLIENT_ID, new Date().toISOString())
    .run();
  const tok = await issueTokens(db, userId, APPROVAL_CLIENT_ID);
  try {
    const id = await mcpIdentity(k.env, tok.accessToken);
    if (!id) {
      await close("no connector access");
      return { ok: false, status: 403, text: "Not done: your AI Connector access is off or your account is inactive." };
    }
    if (!isRouteRow(row)) {
      const sw = await actionSwitches(db);
      if (!sw.master || owner !== userId) return { ok: false, status: 403, text: "Not sent: AI actions are switched off, or this is not your own email." };
      const sent = await runKind(k, id, tok.accessToken, row, sw, { yes: false }, "approved by the person in the ERP");
      return { ok: !sent.result.isError, status: sent.status, text: sent.result.content[0]?.text ?? "" };
    }
    const o = await confirmRouteAction(routeDepsAs(k, id, tok.accessToken, (p, q, company) => readAs(k, tok.accessToken, p, q, company)), row, APPROVAL_CLIENT_ID, true, attachment, forOwner, typed);
    return { ok: !o.isError, status: o.status, text: o.text, ...(o.more ? { more: true } : {}) };
  } finally {
    await dropClickTokens(db, tok.tokenId, APPROVAL_CLIENT_ID);
  }
}

async function asClickToken<T>(k: InnerCaller, userId: number, refused: T, run: (deps: RouteWriteDeps) => Promise<T>): Promise<T> {
  const db = k.env.DB;
  await db
    .prepare("INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, 'ERP approval list', '[]', ?) ON CONFLICT (client_id) DO NOTHING")
    .bind(APPROVAL_CLIENT_ID, new Date().toISOString())
    .run();
  const tok = await issueTokens(db, userId, APPROVAL_CLIENT_ID);
  try {
    const id = await mcpIdentity(k.env, tok.accessToken);
    if (!id) return refused;
    return await run(routeDepsAs(k, id, tok.accessToken, (p, q, company) => readAs(k, tok.accessToken, p, q, company)));
  } finally {
    await dropClickTokens(db, tok.tokenId, APPROVAL_CLIENT_ID);
  }
}

const NO_CONNECTOR_ACCESS = "Not done: your AI Connector access is off or your account is inactive.";

/**
 * Undo of an AI change, from the person's own ERP session (owner 2026-12-17): reads and checks AS the person
 * through a click token minted for this request and revoked after it, and files the reverse on their approval
 * list. Nothing runs here.
 */
export async function proposeUndoAs(k: InnerCaller, userId: number, changeId: string): Promise<UndoOutcome> {
  return asClickToken(k, userId, { ok: false, status: 403, text: NO_CONNECTOR_ACCESS }, (deps) => proposeUndo(k.env.DB, deps, changeId));
}

/**
 * Retry of the person's own expired or failed AI change (Hookka #1827, #1831), from their own ERP session: read
 * and checked again AS the person through a click token, then filed as a NEW change on their approval list.
 * Nothing runs here.
 */
export async function retryChangeAs(k: InnerCaller, userId: number, id: string): Promise<RetryOutcome> {
  return asClickToken<RetryOutcome>(k, userId, { ok: false, status: 403, text: NO_CONNECTOR_ACCESS }, (deps) => retryChange(k.env.DB, deps, id));
}

/** Continue of the person's own bulk change that stopped part way: only the rows that have not run. */
export function continueBulkAs(k: InnerCaller, userId: number, row: PendingAction): Promise<ApprovedRun> {
  return runApprovedAction(k, userId, row, undefined, undefined, true);
}

/**
 * The person's Approve of an undo prepared in the ERP: as runApprovedAction, without an AI connection (none
 * proposed it), with the same switch, permission and stale-record checks.
 */
export async function runApprovedUndo(k: InnerCaller, userId: number, row: PendingAction): Promise<{ ok: boolean; status: number; text: string }> {
  const db = k.env.DB;
  const refused = { ok: false, status: 403, text: NO_CONNECTOR_ACCESS };
  return asClickToken(k, userId, refused, async (deps) => {
    const o = await confirmRouteAction(deps, row, APPROVAL_CLIENT_ID, true);
    return { ok: !o.isError, status: o.status, text: o.text };
  });
}

/**
 * The one runner for a row taken off the ERP approval list: an undo row (token UNDO_TOKEN_ID) runs as an undo,
 * every other row through runApprovedAction. Every Approve path calls this, never runApprovedAction directly:
 * the single Approve, Approve all (routes/mcpAdmin-approvals.ts) and the delegate approve still to come (#6617),
 * so an undo is never run as a plain route write. A delegate's forOwner does not apply to an undo row.
 */
export function runApprovedRow(k: InnerCaller, userId: number, row: PendingAction, attachment?: string, forOwner?: number, typed?: string): Promise<ApprovedRun> {
  return row.tokenId === UNDO_TOKEN_ID ? runApprovedUndo(k, userId, row) : runApprovedAction(k, userId, row, attachment, forOwner, false, typed);
}

export async function cancelTool(c: Context<HonoEnv>, id: Identity, confirmationId: string): Promise<Outcome> {
  const row = confirmationId ? await claimPendingAction(c.env.DB, confirmationId, id.tokenId, id.user.id, "cancelled", true) : null;
  if (!row) return (await repeatedConfirmation(c, id, confirmationId, "cancel")) ?? { result: text(UNKNOWN_CONFIRMATION, true), status: 404, note: "unknown or used", target: "cancel" };
  return { result: text("Cancelled. Nothing was booked, sent or written."), status: 200, note: "", target: `cancel ${row.summary}` };
}


/** JSON-RPC requests in one POST. Calls earlier in a batch are counted against the rate limit too: their log rows are written after the reply. */
export const MAX_BATCH = 10;

const toBase64 = (bytes: Uint8Array): string => {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

async function showMeTool(c: Context<HonoEnv>, args: Record<string, unknown>): Promise<Outcome & { image: ImageItem | null; annotated: ResourceItem | null }> {
  const s = (k: string) => (typeof args[k] === "string" ? (args[k] as string).trim().slice(0, 300) : undefined);
  const hit = resolveShot({ path: s("path"), guide_id: s("guide_id"), label: s("label"), step: typeof args.step === "number" ? args.step : undefined });
  const asked = [s("guide_id"), s("path"), s("label")].filter(Boolean).join(" ");
  if (!hit) {
    return { result: text(JSON.stringify({ matched: false, message: "No screenshot for that yet. Use the page link from how_to / where_is instead; it highlights the button on the real page." })), status: 200, note: "no-guide", target: redactQuestion(asked || "show_me"), image: null, annotated: null };
  }
  const origin = originOf(c);
  const res = await fetch(`${origin}/help-shots/${hit.shot.file}`);
  if (!res.ok) return { result: text(JSON.stringify(showMeText(hit, origin, false))), status: 200, note: `shot fetch ${res.status}`, target: `show_me ${hit.page}`, image: null, annotated: null };
  const b64 = toBase64(new Uint8Array(await res.arrayBuffer()));
  const caption = `Press "${hit.label}" (test data, real layout)`;
  const svg = new TextEncoder().encode(annotatedSvg(hit, b64, caption));
  const annotated: ResourceItem = { type: "resource", resource: { uri: fileUri("show_me", hit.page, `${hit.label}.svg`), mimeType: "image/svg+xml", blob: toBase64(svg) } };
  return { result: text(JSON.stringify(showMeText(hit, origin, true))), status: 200, note: "", target: `show_me ${hit.page} ${hit.label}`.slice(0, 200), image: { type: "image", data: b64, mimeType: "image/webp" }, annotated };
}

/** Inner reads charged to the minute limit after a call: a bulk proposal or a scheduler's sitting counts one per 10 records, or its own confirm would be refused in the same minute (owner 2026-12-25). */
export const extraReads = (tool: string, reads: number): number => (tool === BULK_TOOL || tool === RESCHEDULE_TOOL ? Math.ceil(reads / BULK_ROWS_PER_ACTION) : reads);

async function callTool(c: Context<HonoEnv>, id: Identity, token: string, name: string, rawArgs: unknown): Promise<ToolResult | { content: (ToolResult["content"][number] | ImageItem | ResourceItem)[]; isError?: boolean }> {
  const t0 = Date.now();
  const readsBefore = innerReads.get(c) ?? 0;
  let status = 200;
  let note = "";
  let target = "";
  let result: ToolResult;
  let image: ImageItem | null = null;
  let attached: Attached = [];
  let question: string | null = null;
  let metricIds: string[] | null = null;
  let known = MCP_TOOLS.find((t) => t.name === name);
  const read: ArgsRead = known ? readToolArgs(known, rawArgs) : { ok: true, args: {} };
  const args: Record<string, unknown> = read.ok ? read.args : {};
  let company = companyArg(args);
  const tag = company ? `[${company}] ` : "";
  try {
    const overLimit = await rateLimitRefusal(c.env.DB, personSubject(id.user.id), t0, 1);
    const cacheKey = CACHEABLE_TOOLS.has(name) ? answerCacheKey(id.user.id, company, name, args) : "";
    if (!overLimit && !company && PROPOSES.test(name)) company = await reporterCompany(c.env.DB, id.user.id, null, "");
    const barred = overLimit ? null : await barredCompany(c.env.DB, id.user.id, namedCompanies(args));
    if (barred) {
      result = text(`${NO_SUCH_COMPANY} (${barred}). Nothing was looked up or changed, and no other company was used instead.`, true);
      status = 403;
      note = "no such company";
    } else if (overLimit) {
      result = text(overLimit, true);
      status = 429;
      note = RATE_LIMITED_NOTE;
    } else if (!read.ok) {
      result = text(read.message, true);
      status = 400;
      note = "bad arguments";
    } else if (isHowtoTool(name)) {
      ({ result, status, note, target } = runHowtoTool({ user: id.user, origin: originOf(c) }, name, args));
    } else if (name === "show_me") {
      const o = await showMeTool(c, args);
      ({ result, status, note, target } = o);
      image = o.image;
      attached = o.annotated ? [o.annotated] : [];
    } else if (isScreenTool(name)) {
      ({ result, status, note, target } = runScreenTool({ user: id.user, origin: originOf(c) }, name, args));
    } else if (isRound3Tool(name)) {
      const run = async () => withMetricsResult(name, await runRound3Tool({ read: (p, q) => readValue(c, token, p, q, company), origin: originOf(c), userId: id.user.id, now: t0 }, name, args), t0);
      const o = cacheKey ? await cachedAnswer(cacheKey, t0, run, cacheTtlFor(name)) : await run();
      ({ result, status, note } = o);
      attached = o.attached ?? [];
      target = tag + o.target + ("cached" in o ? " (cached)" : "");
    } else if (name === "sales_summary" || name === "delivery_summary") {
      const w = resolveSummaryWindow(args, myToday());
      if (!w) {
        result = text(BAD_WINDOW, true);
        status = 400;
      } else {
        const o = await cachedAnswer(cacheKey, t0, async () => withMetricsResult(name, await (name === "sales_summary" ? salesSummary(c, token, w, company) : deliverySummary(c, token, w, company, gapsSinceArg(args))), t0));
        ({ result, status, note } = o);
        target = tag + o.target + ("cached" in o ? " (cached)" : "");
      }
    } else if (name === "search" || name === "fetch") {
      const o = name === "search" ? await searchTool(c, token, String(args.query ?? args.q ?? "").trim(), company) : await fetchTool(c, token, args.id, company);
      ({ result, status, note } = o);
      target = tag + o.target;
    } else if (name === "document_flow") {
      const o = await documentFlowTool(c, token, String(args.number_or_id ?? "").trim(), company);
      ({ result, status, note } = o);
      target = tag + o.target;
    } else if (name === "change_history") {
      const o = await runChangeHistory({ read: (p, q) => readValue(c, token, p, q, company), fieldHidden: (f) => moneyKeyHidden(f, moneySightOf(id.user)) }, String(args.number ?? "").trim(), args.limit);
      result = text(o.text, o.isError);
      ({ status, note } = o);
      target = tag + o.target;
    } else if (name === "get_pdf") {
      const o = await getPdfTool(c, id, token, String(args.type ?? ""), String(args.id ?? "").trim(), company, args.part);
      ({ result, status, note } = o);
      attached = o.attached;
      target = tag + o.target;
    } else if (name === "get_document") {
      const o = await getDocumentTool(c, id, token, String(args.number ?? "").trim(), args.attachments !== false, company);
      ({ result, status, note } = o);
      attached = o.attached;
      target = tag + o.target;
    } else if (name === "get_file") {
      const o = await getFileTool(c, id, token, String(args.id ?? "").trim(), args.part, company);
      ({ result, status, note } = o);
      attached = o.attached;
      target = tag + o.target;
    } else if (name === "get_export") {
      const o = await runGetExport(async (p) => {
        const res = await innerGet(c, token, p, company);
        return { status: res.status, contentType: res.headers.get("content-type") ?? "", disposition: res.headers.get("content-disposition"), body: res.ok ? new Uint8Array(await res.arrayBuffer()) : new Uint8Array() };
      }, String(args.path ?? "").trim(), args.query, args.part);
      result = text(o.text, o.isError);
      ({ status, note } = o);
      attached = o.attached;
      target = tag + o.target;
    } else if (name === "propose_meeting" || name === "propose_email") {
      const o = await proposeTool(c, id, token, name === "propose_meeting" ? "meeting" : "email", args, company);
      ({ result, status, note } = o);
      target = tag + o.target;
    } else if (name === "propose_mail_reply" || name === "propose_note") {
      const o = await proposeWriteTool(c, id, token, name === "propose_mail_reply" ? "mail_reply" : "note", args, company);
      ({ result, status, note } = o);
      target = tag + o.target;
    } else if (isRouteTool(name)) {
      const o = await runRouteTool(routeDeps(c, id, token), name, args, company);
      result = text(o.text, o.isError);
      ({ status, note } = o);
      target = tag + o.target;
    } else if (name === "metric_definition") {
      const o = metricDefinition(args, scmAreaReadable(id.user, "scm.finance.accounting"));
      result = text(JSON.stringify(o.body));
      ({ note, target } = o);
    } else if (isReadExtraTool(name)) {
      const o = await runReadExtra((p, q) => readValue(c, token, p, q, company).then((r) => (r.ok ? { ok: true as const, status: r.status, value: r.value } : { ok: false as const, status: r.status, message: r.message, note: r.note })), name, args, myToday());
      ({ result } = withMetricsResult(name, { result: text(o.text, o.isError) }, t0));
      ({ status, note } = o);
      target = tag + o.target;
    } else if (name === WRONG_ANSWER_TOOL.name) {
      const o = await wrongAnswerTool(c, id, args, company);
      result = o.structured && o.ok ? text(JSON.stringify({ message: o.text, ...o.structured })) : text(o.text, !o.ok);
      ({ status, note, target } = o);
      question = o.questionRedacted;
      metricIds = o.metricIds;
    } else if (name === "confirm_action" || name === "cancel_action") {
      const o = name === "confirm_action" ? await confirmTool(c, id, token, String(args.confirmationId ?? "").trim()) : await cancelTool(c, id, String(args.confirmationId ?? "").trim());
      ({ result, status, note } = o);
      target = o.target;
    } else if (name === "whoami") {
      const sw = await actionSwitches(c.env.DB);
      const mods = await moduleSwitches(c.env.DB, WRITE_MODULES);
      result = text(
        JSON.stringify({
          name: id.user.name,
          email: id.user.email,
          position: id.user.position_name,
          department: id.user.department_name,
          actionsAllowed: sw.master,
          actions: { meetingsAndEmail: sw.master, mailReplies: kindAllowed("mail_reply", sw), serviceCaseNotes: kindAllowed("note", sw) },
          erpChanges: Object.fromEntries(Object.entries(mods).map(([m, v]) => [m, !sw.master || !v.on ? "off" : v.high ? "on, including high-risk" : "on (normal changes only)"])),
          limits: {
            toolCalls: `${RATE_PER_MINUTE} a minute per person (every tool); no limit per day`,
            confirmedActions: "no limit: as many confirmed actions a day as the person approves",
            confirmation: `${PENDING_TTL_MS / 60_000} minutes, single use, this connection and this person only`,
            allPages: `erp_get all_pages: true reads page 1, 2, 3 ... up to ${ALL_PAGES_MAX_ROWS} rows / 40 pages in one call; export_excel up to 5,000 rows; no other tool pages. Every page read counts as one of the ${RATE_PER_MINUTE} a minute`,
          },
        }),
      );
    } else if (name === WRITE_LIST_TOOL) {
      const out = listWriteActions({ user: id.user, actions: await actionSwitches(c.env.DB), modules: await moduleSwitches(c.env.DB, WRITE_MODULES) }, args);
      target = out.target;
      result = text(out.text, out.isError);
      if (out.isError) status = 400;
    } else if (name === "list_modules") {
      result = text(JSON.stringify({ readOnly: true, modules: moduleCatalog(mcpAppRoutes()), tip: "Call list_endpoints with a prefix, then erp_get. A module you may not open answers 'not available to your role'." }));
    } else if (name === "list_endpoints") {
      const prefix = String(args.prefix ?? "");
      target = prefix;
      const d = classifyPath(prefix);
      if (!d.ok) {
        result = text(d.reason, true);
        status = 400;
      } else {
        result = text(JSON.stringify({ prefix: d.path, endpoints: readablePaths(mcpAppRoutes(), d.path).slice(0, 300) }));
      }
    } else if (name === "erp_get" && typedPathRefusal(String(args.path ?? ""))) {
      result = text(typedPathRefusal(String(args.path ?? "")) ?? "", true);
      status = 400;
      note = "escaped path";
    } else if (name === "erp_get") {
      const fields = Array.isArray(args.fields) ? (args.fields as unknown[]).map(String).filter(Boolean).slice(0, 40) : [];
      const query = (args.query as Record<string, unknown> | undefined) ?? undefined;
      const r = args.all_pages === true ? await readAllPagesEndpoint(c, token, String(args.path ?? ""), query, company, fields) : await readEndpoint(c, token, String(args.path ?? ""), query, company, fields);
      result = r.result;
      status = r.status;
      note = r.note;
      target = tag + r.target;
    } else if (TOOL_REGISTRY.runnerOf(name)) {
      const run = TOOL_REGISTRY.runnerOf(name) as NonNullable<ReturnType<typeof TOOL_REGISTRY.runnerOf>>;
      const o = await run(slotDeps(c, id, token, company, t0, TOOL_REGISTRY.areaOf(name)), name, args);
      result = text(o.text, o.isError);
      ({ status, note } = o);
      target = tag + o.target;
    } else {
      result = text(`Unknown tool: ${name}`, true);
      status = 400;
    }
  } catch (e) {
    console.warn(`[mcp] ${name} failed:`, e instanceof Error ? e.message : String(e));
    result = text(TOOL_FAILED, true);
    status = 500;
    note = "tool failed";
  }
  if (status !== 429) await chargeExtraReads(c.env.DB, personSubject(id.user.id), t0, extraReads(name, (innerReads.get(c) ?? 0) - readsBefore));
  if (name.startsWith("propose_") || name === "confirm_action") {
    const plain = handOff({ text: result.content[0]?.text ?? "", isError: !!result.isError, note });
    result = { ...result, content: [{ type: "text", text: plain.text }, ...(plain.assistant ? [{ type: "text" as const, text: plain.assistant }] : []), ...result.content.slice(1)] };
  }
  result = withStructured(name, result);
  const extra: Attached = result.isError ? [] : [...(image ? [image] : []), ...attached];
  const done = logCall(c.env.DB, {
    tokenId: id.tokenId, userId: id.user.id, clientId: id.clientId, tool: name, target, status, ok: !result.isError, note: noteOrRefusal(note, !result.isError, result.content[0]), ms: Date.now() - t0,
    questionRedacted: question ?? (questionOf(args) || null), metricIds, errorClass: errorClassOf(status, !result.isError, note), clientVersion: clientVersionOf(c.req.header("user-agent")),
  });
  const after = Promise.all([done, checkReadAlarm(c.env, id.user, sizeOf([...result.content, ...extra]))]);
  try {
    c.executionCtx.waitUntil(after);
  } catch {
    await after;
  }
  return withDataNotice({ ...result, content: [...result.content, ...extra] });
}

/** The company whose hub key files the person's tickets, picked the way middleware/companyContext.ts picks the active company for an inner call. */
export async function reporterCompany(db: Env["DB"], userId: number, pick: string | null, host: string): Promise<string | null> {
  const cos = (await db.prepare("SELECT id, code FROM companies WHERE is_active = 1 ORDER BY id").all<{ id: number | string; code: string }>()).results;
  if (!cos.length) return null;
  let allowed = cos;
  if (cos.length > 1) {
    const grants = (await db.prepare("SELECT company_id FROM user_companies WHERE user_id = ?").bind(userId).all<{ company_id: number | string }>()).results;
    const ids = new Set(grants.map((g) => Number(g.company_id)));
    allowed = cos.filter((co) => ids.has(Number(co.id)));
  }
  if (!allowed.length) return null;
  const want = (pick ?? "").trim().toLowerCase();
  const chosen =
    (want ? allowed.find((co) => co.code.toLowerCase() === want || String(co.id) === want) : undefined) ??
    allowed.find((co) => co.code === defaultCompanyCodeForHost(host)) ??
    allowed[0];
  return String(chosen.code);
}

/** The hub address and this company's hub key, resolved exactly as routes/itSupport.ts does; null while either is unset. */
export function hubConfigFor(env: Env, companyCode: string | null): HubConfig | null {
  const base = (env.IT_HUB_URL ?? "").trim().replace(/\/+$/, "");
  const secret = companyCode && /^[A-Z0-9]{2,12}$/.test(companyCode) ? (env as unknown as Record<string, unknown>)[`IT_HUB_API_KEY_${companyCode}`] : undefined;
  const key = typeof secret === "string" ? secret.trim() : "";
  return base && key ? { base, key } : null;
}

const glossaryDefinition = (metricId: string): string | null => {
  const k = metricId.trim().toLowerCase().replace(/[_.]+/g, " ");
  const t = GLOSSARY.find((g) => g.term.toLowerCase() === k || g.aliases.some((a) => a.toLowerCase() === k));
  return t ? t.definition.slice(0, 500) : null;
};

async function wrongAnswerTool(c: Context<HonoEnv>, id: Identity, args: Record<string, unknown>, company: string | null) {
  const u = id.user;
  const code = await reporterCompany(c.env.DB, u.id, company, new URL(originOf(c)).host);
  return reportWrongAnswer(
    {
      reporter: { id: String(u.id), reporterId: String(u.id), name: u.name?.trim() || u.email, email: u.email, company: code ?? "", department: u.department_name ?? null },
      hub: hubConfigFor(c.env, code),
      store: feedbackStore(c.env.DB, code),
      fetch: (input, init) => fetch(input, init),
      now: new Date(),
      mcpVersion: SERVER_INFO.version,
      newId: () => `mcpf_${randomId()}`,
      metricDefinition: glossaryDefinition,
    },
    args,
  );
}

const randomId = (): string => crypto.randomUUID().replace(/-/g, "").slice(0, 20);

async function handleRpc(c: Context<HonoEnv>, id: Identity, token: string, m: RpcReq): Promise<unknown> {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: m.id ?? null, result });
  switch (m.method) {
    case "initialize": {
      const asked = String(m.params?.protocolVersion ?? "");
      const protocolVersion = MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
      return reply({ protocolVersion, capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: MCP_INSTRUCTIONS });
    }
    case "ping":
      return reply({});
    case "tools/list":
      {
        const sw = await actionSwitches(c.env.DB);
        const mods = await moduleSwitches(c.env.DB, WRITE_MODULES);
        return reply({ tools: visibleTools(withOutputSchemas(MCP_TOOLS), id.user, sw, TOOL_REGISTRY.isWrite).filter((t) => routeToolVisible(t.name, sw.master, mods)) });
      }
    case "tools/call":
      return reply(await callTool(c, id, token, String(m.params?.name ?? ""), m.params?.arguments));
    case "resources/list":
      return reply({ resources: [] });
    case "prompts/list":
      return reply({ prompts: [...PROMPTS, ...visibleRolePrompts(id.user, await actionSwitches(c.env.DB)), ...HOWTO_PROMPTS, ...SCREEN_PROMPTS] });
    case "prompts/get": {
      const pname = String(m.params?.name ?? "");
      const pargs = (m.params?.arguments as Record<string, unknown> | undefined) ?? {};
      const ptext = promptText(pname, pargs) ?? rolePromptText(pname, pargs) ?? howtoPromptText(pname, pargs) ?? screenPromptText(pname, pargs);
      if (ptext === null) return { jsonrpc: "2.0", id: m.id ?? null, error: { code: -32602, message: `Unknown prompt: ${pname}` } };
      return reply({ description: [...PROMPTS, ...ROLE_PROMPTS, ...HOWTO_PROMPTS, ...SCREEN_PROMPTS].find((x) => x.name === pname)?.description ?? "", messages: [{ role: "user", content: { type: "text", text: ptext } }] });
    }
    default:
      if (m.id === undefined || m.id === null || (m.method ?? "").startsWith("notifications/")) return null;
      return { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `Method not found: ${m.method ?? ""}` } };
  }
}

/** The person behind a connector token, or null (unknown / revoked / inactive / access removed). */
export async function mcpIdentity(env: Env, token: string): Promise<Identity | null> {
  const row = await resolveAccessToken(env.DB, token);
  if (!row) return null;
  const user = await connectorUser(env, row.userId);
  if (!user) return null;
  return { tokenId: row.tokenId, clientId: row.clientId, user };
}

/** The person, when they are active and may use the AI Connector. */
export async function connectorUser(env: Env, userId: number): Promise<AuthUser | null> {
  const user = await getUserById(env, userId);
  if (!user || user.status !== "active") return null;
  return (await hasMcpAccess(env.DB, user.id, isMcpAdmin(user))) ? user : null;
}

app.post("/", async (c) => {
  const token = (c.req.header("authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
  const id = token ? await mcpIdentity(c.env, token) : null;
  if (!id) {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }, 401, {
      "WWW-Authenticate": `Bearer realm="houzs-erp", resource_metadata="${originOf(c)}/.well-known/oauth-protected-resource/api/mcp"${token ? ', error="invalid_token"' : ""}`,
    });
  }
  rememberVerified(token, id, Date.now());
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  const msgs = Array.isArray(body) ? (body as RpcReq[]) : [body as RpcReq];
  if (msgs.length > MAX_BATCH) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `At most ${MAX_BATCH} requests in one batch.` } }, 400);
  const out: unknown[] = [];
  for (const m of msgs) {
    const r = await handleRpc(c, id, token, m);
    if (r) out.push(r);
  }
  if (out.length === 0) return c.body(null, 202);
  return c.json(Array.isArray(body) ? out : out[0]);
});

app.get("/", (c) => c.json({ error: "Use POST (MCP Streamable HTTP)." }, 405, { Allow: "POST" }));
app.delete("/", (c) => c.body(null, 405, { Allow: "POST" }));

export default app;
