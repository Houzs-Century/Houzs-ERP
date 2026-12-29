/** Every session token the copy hands out carries this, and only marked tokens are read.
 *  The dot cannot occur in a real token. */
export const TOKEN_MARK = "rv1.";
/** Lets the proxy send a request with no token (a picture, a preview) to the copy. It grants nothing. */
export const REVIEW_COOKIE = "hz_review";
const COOKIE_SECONDS = 12 * 60 * 60;
const SIGN_OUT = new Set(["/api/auth/logout", "/api/auth/logout-all", "/api/threepl/auth/logout"]);
/** Every address whose answer can carry a session token. A test holds this against the routes that make one. */
export const ANSWERS_WITH_SESSION = [/^\/api\/auth\//, /^\/api\/threepl\/auth\//, /^\/api\/users\/[^/]+\/impersonate$/];

const bearerOf = (headers: Headers): string => {
  const header = headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
};

export const carriesReviewToken = (request: Request): boolean => bearerOf(request.headers).startsWith(TOKEN_MARK);

/** The request as the app may see it: the mark removed, any unmarked credential and every cookie dropped. */
export function unmarked(request: Request): Request {
  const headers = new Headers(request.headers);
  const token = bearerOf(headers);
  if (token.startsWith(TOKEN_MARK)) headers.set("authorization", `Bearer ${token.slice(TOKEN_MARK.length)}`);
  else headers.delete("authorization");
  headers.delete("cookie");
  return new Request(request, { headers });
}

const cookie = (on: boolean): string =>
  `${REVIEW_COOKIE}=${on ? "1" : ""}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${on ? COOKIE_SECONDS : 0}`;

async function markedBody(response: Response): Promise<string | null> {
  if (!(response.headers.get("content-type") ?? "").includes("json")) return null;
  const body = (await response.clone().json()) as Record<string, unknown> | null;
  if (typeof body?.token !== "string" || !body.token) return null;
  return JSON.stringify({ ...body, token: TOKEN_MARK + body.token });
}

/** The app's answer with its token marked and the review cookie set, renewed or cleared. */
export async function marked(path: string, request: Request, response: Response): Promise<Response> {
  const body = ANSWERS_WITH_SESSION.some((re) => re.test(path)) ? await markedBody(response) : null;
  const over = response.status === 401 || SIGN_OUT.has(path);
  const signedIn = body !== null || (response.status < 400 && carriesReviewToken(request));
  if (body === null && !over && !signedIn) return response;
  const out = new Response(body ?? response.body, response);
  if (body !== null) out.headers.delete("content-length");
  if (over || signedIn) out.headers.append("set-cookie", cookie(!over));
  return out;
}
