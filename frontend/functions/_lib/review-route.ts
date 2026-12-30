/**
 * Which requests belong to the store-review copy (docs/modules/store-review-copy.md).
 * Call only when the review address is set. The review Worker adds and strips the
 * token mark; this side only reads it.
 */

/** The review Worker's service binding. */
export type ReviewBinding = { fetch(request: Request): Promise<Response> };

/* The dot cannot occur in a real token, so a real one never carries the mark. */
const TOKEN_MARK = "rv1.";
const COOKIE = "hz_review";
const SIGN_IN_BY_EMAIL = ["/api/auth/login", "/api/auth/forgot-password"];
/* The customer and supplier link pages send their link's own token, which never carries the mark. */
const LINK_PAGES = ["/api/portal/", "/api/supplier-portal/"];
/* The only answers that end a review visit on this device. */
const ENDS_REVIEW = new Set([
  "/api/auth/login",
  "/api/auth/pin-login",
  "/api/auth/totp/login",
  "/api/auth/accept-invite",
  "/api/auth/logout",
  "/api/auth/logout-all",
]);

/** Longest sign-in body read to find the address. A longer one cannot be told apart, so it is refused. */
export const SIGN_IN_PEEK_LIMIT = 4096;

/** The setting as compared, or null when the review copy is off. */
export function reviewAddress(setting: string | undefined): string | null {
  return setting?.trim().toLowerCase() || null;
}

function routedPath(url: string): string {
  const { pathname } = new URL(url);
  try {
    return decodeURI(pathname);
  } catch {
    return pathname;
  }
}

async function peekText(request: Request): Promise<string | null> {
  const reader = request.clone().body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > SIGN_IN_PEEK_LIMIT) {
      void reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** The address as the backend would read it, whatever shape it was typed in. */
async function signInEmail(text: string): Promise<string | null> {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  const email = (body as { email?: unknown } | null)?.email;
  return String(email || "").toLowerCase().trim();
}

const hasReviewCookie = (request: Request): boolean =>
  (request.headers.get("cookie") ?? "").split(";").some((part) => {
    const [name, ...value] = part.split("=");
    return name.trim() === COOKIE && value.join("=").trim() !== "";
  });

/**
 * A sign-in by email is decided by the address typed and nothing else. Any other
 * request is decided by its token; the cookie counts only when there is none, or
 * on a link page, and never on a sign-in or connector address. The body is left
 * unread.
 */
export async function isReviewRequest(request: Request, address: string): Promise<boolean | "too-long"> {
  const path = routedPath(request.url);
  if (request.method === "POST" && SIGN_IN_BY_EMAIL.includes(path)) {
    const text = await peekText(request);
    return text === null ? "too-long" : (await signInEmail(text)) === address;
  }
  const authorization = request.headers.get("authorization");
  if (authorization) {
    if (!/^Bearer\s+/i.test(authorization)) return false;
    if (authorization.replace(/^Bearer\s+/i, "").startsWith(TOKEN_MARK)) return true;
    return LINK_PAGES.some((prefix) => path.startsWith(prefix)) && hasReviewCookie(request);
  }
  if (path.startsWith("/api/auth/") || path === "/api/mcp" || path.startsWith("/api/mcp/")) return false;
  return hasReviewCookie(request);
}

/** A successful real sign-in or sign-out ends what a review visit left behind. */
function forgetReview(request: Request, response: Response): Response {
  if (request.method !== "POST" || !response.ok) return response;
  if (!ENDS_REVIEW.has(routedPath(request.url)) || !hasReviewCookie(request)) return response;
  const out = new Response(response.body, response);
  out.headers.append("set-cookie", `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
  return out;
}

const unavailable = (): Response =>
  Response.json({ error: "The review copy is not available right now. Try again in a few minutes." }, { status: 503 });

/**
 * Answers one request while the review copy is on. A review request the copy
 * cannot answer, or one that cannot be told apart, gets 503 and never reaches
 * production.
 */
export async function serveWithReview(
  request: Request,
  address: string,
  toReview: ((request: Request) => Promise<Response>) | null,
  toProduction: () => Promise<Response>,
): Promise<Response> {
  try {
    const review = await isReviewRequest(request, address);
    if (review === "too-long") return Response.json({ error: "That sign-in request is too long." }, { status: 413 });
    if (review) return toReview ? await toReview(request) : unavailable();
  } catch (err) {
    console.error("[review] the review copy did not answer:", err instanceof Error ? err.message : String(err));
    return unavailable();
  }
  return forgetReview(request, await toProduction());
}
