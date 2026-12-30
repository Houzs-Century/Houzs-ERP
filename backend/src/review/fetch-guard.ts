/** Where the review copy may send a request: its own REST API and static files on its own host. */
export type EgressPolicy = { restOrigin: string; ownOrigin: string };

const REST_PREFIX = "/rest/v1/";
const SCHEMAS = new Set(["scm", "public"]);
const STATIC_FILE = /^(\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+\.(css|gif|ico|jpeg|jpg|js|json|otf|png|svg|ttf|webp|woff|woff2)$/;
const CREDENTIAL_HEADER = /^(authorization|cookie|apikey|proxy-authorization|x-.*)$/i;

function refusal(request: Request, policy: EgressPolicy | null): string | null {
  if (!policy) return "outside calls are not set up";
  const url = new URL(request.url);
  if (url.protocol !== "https:" || url.username || url.password) return "only plain https addresses";
  if (/%2f|%5c/i.test(url.pathname)) return "an encoded separator in the path";
  if (url.origin === policy.restOrigin) {
    if (!url.pathname.startsWith(REST_PREFIX)) return "only the REST API of the review project";
    for (const header of ["accept-profile", "content-profile"]) {
      const schema = request.headers.get(header);
      if (schema !== null && !SCHEMAS.has(schema)) return "a database schema the copy does not use";
    }
    return null;
  }
  if (url.origin === policy.ownOrigin) {
    if (request.method !== "GET" && request.method !== "HEAD") return "only reads of static files on our own host";
    if (url.search || !STATIC_FILE.test(url.pathname) || /^\/api\//i.test(url.pathname)) return "not a static file";
    for (const name of request.headers.keys()) if (CREDENTIAL_HEADER.test(name)) return "a static file read carries no credential";
    return null;
  }
  return "an unknown host";
}

/** `fetch` that sends only what the policy allows and never follows a redirect. Everything else throws. */
export function guardedFetch(send: typeof fetch, policy: () => EgressPolicy | null): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const why = refusal(request, policy());
    if (why) throw new TypeError(`[review] outside call refused: ${why} (${new URL(request.url).host})`);
    return send(new Request(request, { redirect: "manual" }));
  }) as typeof fetch;
}
