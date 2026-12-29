// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";

import { onRequest } from "../api/[[path]]";
import { SIGN_IN_PEEK_LIMIT, isReviewRequest, reviewAddress } from "./review-route";

const ADDRESS = "reviewer@store-review.invalid";
const ORIGIN = "https://erp.houzscentury.com";
const PRODUCTION = "https://autocount-sync-api.houzs-erp.workers.dev";

function post(path: string, body: string, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${path}`, { method: "POST", body, headers });
}

const get = (path: string, headers: Record<string, string> = {}) => new Request(`${ORIGIN}${path}`, { headers });

const signIn = (email: unknown, headers: Record<string, string> = {}) =>
  post("/api/auth/login", JSON.stringify({ email, password: "typed-by-the-person" }), headers);

type Env = Parameters<typeof onRequest>[0]["env"];

async function run(request: Request, env: Env, production: () => Response = () => new Response("production")) {
  const upstream = vi.fn(async (_req: Request) => production());
  vi.stubGlobal("fetch", upstream);
  const response = await onRequest({ request, env });
  return { response, upstream };
}

const copy = () => ({ fetch: vi.fn(async (_req: Request) => new Response("copy")) });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("without the setting", () => {
  it.each([undefined, "", "   "])("sends a review-looking request exactly as before (setting %j)", async (setting) => {
    const binding = copy();
    const request = signIn(ADDRESS, {
      Authorization: "Bearer rv1.abc",
      cookie: "hz_review=1",
      "CF-Connecting-IP": "203.0.113.9",
    });
    const sent = await request.clone().text();
    const clone = vi.spyOn(request, "clone");
    const { response, upstream } = await run(request, { STORE_REVIEW_COPY_EMAIL: setting, REVIEW_APP: binding });

    expect(await response.text()).toBe("production");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(binding.fetch).not.toHaveBeenCalled();
    expect(clone).not.toHaveBeenCalled();
    const fwd = upstream.mock.calls[0][0];
    expect(fwd.url).toBe(`${PRODUCTION}/api/auth/login`);
    expect(fwd.method).toBe("POST");
    expect(Object.fromEntries(fwd.headers)).toEqual({
      ...Object.fromEntries(request.headers),
      "x-forwarded-host": "erp.houzscentury.com",
      "x-houzs-client-ip": "203.0.113.9",
    });
    expect(await fwd.text()).toBe(sent);
  });
});

describe("routing decision", () => {
  it.each([ADDRESS, ADDRESS.toUpperCase(), `  ${ADDRESS}  `, "Reviewer@Store-Review.Invalid"])(
    "takes sign-in and forgot-password for %j to the copy",
    async (typed) => {
      for (const path of ["/api/auth/login", "/api/auth/forgot-password"]) {
        expect(await isReviewRequest(post(path, JSON.stringify({ email: typed })), ADDRESS)).toBe(true);
      }
    },
  );

  it.each([[[ADDRESS]], [[[ADDRESS.toUpperCase()]]]])("reads an address sent as %j the way the backend does", async (typed) => {
    expect(await isReviewRequest(post("/api/auth/forgot-password", JSON.stringify({ email: typed })), ADDRESS)).toBe(true);
  });

  it("sends a real token that happens to start like the old mark to production", async () => {
    expect(await isReviewRequest(get("/api/so", { Authorization: "Bearer rv_Zk3-9aQ", cookie: "hz_review=1" }), ADDRESS)).toBe(false);
  });

  it("reads the setting in any case and with spaces", () => {
    expect(reviewAddress(`  ${ADDRESS.toUpperCase()} `)).toBe(ADDRESS);
    expect(reviewAddress(undefined)).toBeNull();
  });

  it("reads an encoded sign-in address the way the router does", async () => {
    expect(await isReviewRequest(post("/api/auth/%6Cogin", JSON.stringify({ email: ADDRESS })), ADDRESS)).toBe(true);
  });

  it.each([
    ["another address", JSON.stringify({ email: "someone@example.com" })],
    ["an address that only starts the same", JSON.stringify({ email: `${ADDRESS}.example.com` })],
    ["no address", JSON.stringify({ password: "x" })],
    ["a non-text address", JSON.stringify({ email: 7 })],
    ["a body that is not JSON", "email=reviewer"],
    ["an empty body", ""],
    ["null", "null"],
  ])("leaves a sign-in with %s on production", async (_name, body) => {
    const stale = { Authorization: "Bearer rv1.old", cookie: "hz_review=1" };
    expect(await isReviewRequest(post("/api/auth/login", body, stale), ADDRESS)).toBe(false);
  });

  it("takes a marked token to the copy and leaves a real one, cookie or not", async () => {
    expect(await isReviewRequest(get("/api/so", { Authorization: "Bearer rv1.abc" }), ADDRESS)).toBe(true);
    expect(await isReviewRequest(get("/api/auth/me", { Authorization: "bearer  rv1.abc" }), ADDRESS)).toBe(true);
    expect(await isReviewRequest(get("/api/so", { Authorization: "Bearer abc" }), ADDRESS)).toBe(false);
    expect(await isReviewRequest(get("/api/so", { Authorization: "Bearer abc", cookie: "hz_review=1" }), ADDRESS)).toBe(false);
    expect(await isReviewRequest(get("/api/so", { Authorization: "Basic abc", cookie: "hz_review=1" }), ADDRESS)).toBe(false);
  });

  it("uses the cookie only for a request with no token", async () => {
    const cookie = { cookie: "theme=dark; hz_review=1" };
    expect(await isReviewRequest(get("/api/files/photo.jpg", cookie), ADDRESS)).toBe(true);
    expect(await isReviewRequest(get("/api/files/photo.jpg", { cookie: "hz_review=" }), ADDRESS)).toBe(false);
    expect(await isReviewRequest(get("/api/files/photo.jpg", { cookie: "xhz_review=1" }), ADDRESS)).toBe(false);
    expect(await isReviewRequest(get("/api/files/photo.jpg"), ADDRESS)).toBe(false);
  });

  it.each(["/api/portal/case", "/api/portal/case/attachments/3", "/api/supplier-portal/case"])(
    "lets the cookie decide the link page %s, whose token has no mark",
    async (path) => {
      const link = { Authorization: "Bearer link-token" };
      expect(await isReviewRequest(get(path, { ...link, cookie: "hz_review=1" }), ADDRESS)).toBe(true);
      expect(await isReviewRequest(get(path, link), ADDRESS)).toBe(false);
      expect(await isReviewRequest(get(path, { Authorization: "Basic abc", cookie: "hz_review=1" }), ADDRESS)).toBe(false);
    },
  );

  it.each([
    "/api/assr/portal/case",
    "/api/portal-settings",
    "/api/portalx/case",
    "/api/supplier-portals",
    "/api/portal/../so",
    "/api/portal/%2e%2e/so",
    "/api/so/api/portal/case",
  ])("keeps a real token on %s on production, cookie or not", async (path) => {
    expect(await isReviewRequest(get(path, { Authorization: "Bearer abc", cookie: "hz_review=1" }), ADDRESS)).toBe(false);
  });

  it.each(["/api/auth/me", "/api/auth/reset-password", "/api/%61uth/me", "/api/mcp", "/api/mcp/brief"])(
    "never lets the cookie decide %s",
    async (path) => {
      expect(await isReviewRequest(get(path, { cookie: "hz_review=1" }), ADDRESS)).toBe(false);
    },
  );
});

describe("with the setting", () => {
  const env = (binding?: ReturnType<typeof copy>): Env => ({ STORE_REVIEW_COPY_EMAIL: ADDRESS, REVIEW_APP: binding });

  it("hands a review sign-in to the copy with the body intact and the visitor stamped", async () => {
    const binding = copy();
    const request = signIn(ADDRESS.toUpperCase(), { "CF-Connecting-IP": "203.0.113.9", "X-Houzs-Client-IP": "198.51.100.4" });
    const sent = await request.clone().text();
    const { response, upstream } = await run(request, env(binding));

    expect(await response.text()).toBe("copy");
    expect(upstream).not.toHaveBeenCalled();
    const fwd = binding.fetch.mock.calls[0][0];
    expect(fwd.url).toBe(`${ORIGIN}/api/auth/login`);
    expect(fwd.headers.get("X-Houzs-Client-IP")).toBe("203.0.113.9");
    expect(fwd.headers.get("X-Forwarded-Host")).toBe("erp.houzscentury.com");
    expect(await fwd.text()).toBe(sent);
  });

  it("forwards a real sign-in to production with the body intact", async () => {
    const binding = copy();
    const request = signIn("someone@example.com");
    const sent = await request.clone().text();
    const { upstream } = await run(request, env(binding));

    expect(binding.fetch).not.toHaveBeenCalled();
    expect(await upstream.mock.calls[0][0].text()).toBe(sent);
  });

  it("refuses an oversized sign-in body, which it cannot tell apart, and reaches neither side", async () => {
    const binding = copy();
    const sent = JSON.stringify({ email: ADDRESS, filler: "x".repeat(SIGN_IN_PEEK_LIMIT * 4) });
    const chunks = sent.match(/[\s\S]{1,1024}/g) ?? [];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunks.shift();
        if (next === undefined) controller.close();
        else controller.enqueue(new TextEncoder().encode(next));
      },
    });
    const request = new Request(`${ORIGIN}/api/auth/login`, { method: "POST", body, duplex: "half" } as RequestInit);
    const { response, upstream } = await run(request, env(binding));

    expect(response.status).toBe(413);
    expect(binding.fetch).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    ["sign-in", () => signIn(ADDRESS)],
    ["forgot-password", () => post("/api/auth/forgot-password", JSON.stringify({ email: ADDRESS }))],
    ["marked token", () => get("/api/so", { Authorization: "Bearer rv1.abc" })],
    ["cookie", () => get("/api/files/photo.jpg", { cookie: "hz_review=1" })],
  ])("answers a review %s with 503 when the copy is missing or fails", async (_name, request) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const rejecting = { fetch: vi.fn(async (): Promise<Response> => Promise.reject(new Error("down"))) };
    const throwing = {
      fetch: vi.fn((): Promise<Response> => {
        throw new Error("no such service");
      }),
    };
    for (const binding of [undefined, rejecting, throwing]) {
      const { response, upstream } = await run(request(), { STORE_REVIEW_COPY_EMAIL: ADDRESS, REVIEW_APP: binding });
      expect(response.status).toBe(503);
      expect(upstream).not.toHaveBeenCalled();
    }
  });

  it("answers 503 when the sign-in body cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const body = new ReadableStream({ start: (c) => c.error(new Error("broken")) });
    const request = new Request(`${ORIGIN}/api/auth/login`, { method: "POST", body, duplex: "half" } as RequestInit);
    const { response, upstream } = await run(request, env(copy()));

    expect(response.status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("serves everyone else when the copy is not bound", async () => {
    const { response } = await run(get("/api/so", { Authorization: "Bearer abc" }), env());
    expect(await response.text()).toBe("production");
  });

  it("drops the review cookie when a real account signs in", async () => {
    const { response } = await run(signIn("someone@example.com", { cookie: "hz_review=1" }), env(copy()));
    expect(response.headers.get("set-cookie")).toBe("hz_review=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0");
    expect(await response.text()).toBe("production");
  });

  it.each([
    "/api/auth/login",
    "/api/auth/pin-login",
    "/api/auth/totp/login",
    "/api/auth/accept-invite",
    "/api/auth/logout",
    "/api/auth/logout-all",
  ])("drops the review cookie after %s", async (path) => {
    const { response } = await run(post(path, "{}", { cookie: "hz_review=1" }), env(copy()));
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it.each(["/api/auth/forgot-password", "/api/auth/me/password"])("keeps the review cookie after %s", async (path) => {
    const body = JSON.stringify({ email: "someone@example.com" });
    const { response } = await run(post(path, body, { cookie: "hz_review=1" }), env(copy()));
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("keeps the review cookie after a refused sign-in or an ordinary request", async () => {
    const cookie = { cookie: "hz_review=1" };
    const refused = await run(signIn("someone@example.com", cookie), env(copy()), () => new Response("no", { status: 401 }));
    expect(refused.response.headers.get("set-cookie")).toBeNull();
    const ordinary = await run(post("/api/so", "{}", { ...cookie, Authorization: "Bearer abc" }), env(copy()));
    expect(ordinary.response.headers.get("set-cookie")).toBeNull();
  });
});
