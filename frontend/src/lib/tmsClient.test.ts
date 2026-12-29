import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { onUnauthorized } from "../api/client";
import { failedWriteTail } from "../vendor/scm/lib/authed-fetch";
import { AUTH_PASS_KEY, AUTH_TOKEN_KEY } from "./authToken";
import { newIdempotencyKey } from "./idempotency";
import { holdRequests, releaseRequests } from "./sessionHold";
import { TmsError, tms } from "./tmsClient";

let activeCompany: Record<string, string> = {};
vi.mock("./activeCompany", async (original) => ({
  ...(await original<typeof import("./activeCompany")>()),
  companyHeader: () => activeCompany,
}));

interface Sent {
  path: string;
  method: string;
  headers: Headers;
  body: unknown;
}

type Answer = () => Response | Promise<Response>;

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers });
const expired = (): Response => json(401, { error: "session_expired", message: "Your session has expired. Please sign in again." });
const erpRenews = (): Response => json(200, { companies: [] }, { "X-Session-Pass": "new-pass" });

let sent: Sent[] = [];

function answers({ tmsAnswers, erpAnswer }: { tmsAnswers: Answer[]; erpAnswer: Answer }): void {
  const left = [...tmsAnswers];
  vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
    const path = new URL(input, "https://erp.test").href.replace(/^https:\/\/[^/]+/, "");
    sent.push({ path, method: init.method ?? "GET", headers: new Headers(init.headers), body: init.body });
    if (!path.startsWith("/api/tms/")) return Promise.resolve(erpAnswer());
    const next = left.shift();
    return next ? Promise.resolve().then(next) : Promise.reject(new Error("one TMS call too many"));
  });
}

const tmsCalls = (): Sent[] => sent.filter((one) => one.path.startsWith("/api/tms/"));
const erpCalls = (): Sent[] => sent.filter((one) => !one.path.startsWith("/api/tms/"));
const failureOf = async (call: Promise<unknown>): Promise<TmsError> => {
  const error: unknown = await call.then(() => null, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(TmsError);
  return error as TmsError;
};

beforeEach(() => {
  sent = [];
  activeCompany = { "X-Company-Id": "2" };
  localStorage.setItem(AUTH_TOKEN_KEY, "token-1");
  localStorage.setItem(AUTH_PASS_KEY, "old-pass");
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("tms client: what it sends", () => {
  test("login token, pass and picked company go with the call", async () => {
    answers({ tmsAnswers: [() => json(200, { salesOrders: [] })], erpAnswer: erpRenews });
    expect(await tms.get("/parcels?page=2", { signal: null })).toEqual({ salesOrders: [] });
    const [call] = tmsCalls();
    expect(call.path).toBe("/api/tms/parcels?page=2");
    expect(call.headers.get("Authorization")).toBe("Bearer token-1");
    expect(call.headers.get("X-Session-Pass")).toBe("old-pass");
    expect(call.headers.get("X-Company-Id")).toBe("2");
    expect(call.headers.has("Idempotency-Key")).toBe(false);
    expect(erpCalls()).toHaveLength(0);
  });

  test("no company header when none is picked", async () => {
    activeCompany = {};
    answers({ tmsAnswers: [() => json(200, {})], erpAnswer: erpRenews });
    await tms.get("/couriers", { signal: null });
    expect(tmsCalls()[0].headers.has("X-Company-Id")).toBe(false);
  });

  test("nothing is sent without a sign-in", async () => {
    localStorage.clear();
    answers({ tmsAnswers: [], erpAnswer: erpRenews });
    expect((await failureOf(tms.get("/couriers", { signal: null }))).status).toBe(401);
    expect(sent).toHaveLength(0);
  });
});

describe("tms client: a 401 renews the pass and tries once more", () => {
  test("the second try carries the new pass and the same key, body and company", async () => {
    answers({
      tmsAnswers: [expired, () => json(201, { parcels: [] })],
      erpAnswer: () => {
        activeCompany = { "X-Company-Id": "1" };
        return erpRenews();
      },
    });
    await tms.post("/parcels", { courier: "SPX" }, { idempotencyKey: "key-1" });
    const [first, second] = tmsCalls();
    expect(erpCalls()).toHaveLength(1);
    expect(second.headers.get("X-Session-Pass")).toBe("new-pass");
    expect(second.headers.get("Idempotency-Key")).toBe("key-1");
    expect(second.headers.get("X-Company-Id")).toBe("2");
    expect(second.body).toBe(first.body);
  });

  test("a second 401 is the end, and it does not sign anyone out", async () => {
    const signedOut = vi.fn();
    const stop = onUnauthorized(signedOut);
    answers({ tmsAnswers: [expired, expired], erpAnswer: erpRenews });
    const error = await failureOf(tms.get("/couriers", { signal: null }));
    stop();
    expect(error).toMatchObject({ status: 401, code: "session_expired" });
    expect(tmsCalls()).toHaveLength(2);
    expect(erpCalls()).toHaveLength(1);
    expect(signedOut).not.toHaveBeenCalled();
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBe("token-1");
  });

  test("the ERP's own 401 signs out, and the TMS is not asked again", async () => {
    const signedOut = vi.fn();
    const stop = onUnauthorized(signedOut);
    answers({ tmsAnswers: [expired], erpAnswer: () => json(401, { error: "Your session has expired. Please sign in again." }) });
    const error = await failureOf(tms.put("/settings/company", {}));
    stop();
    expect(error.status).toBe(401);
    expect(tmsCalls()).toHaveLength(1);
    expect(signedOut).toHaveBeenCalled();
  });

  test("a write is not repeated under another person's sign-in", async () => {
    answers({
      tmsAnswers: [expired],
      erpAnswer: () => {
        localStorage.setItem(AUTH_TOKEN_KEY, "token-2");
        return erpRenews();
      },
    });
    expect((await failureOf(tms.put("/settings/company", {}))).code).toBe("session_expired");
    expect(tmsCalls()).toHaveLength(1);
  });

  test("calls that expire together share one ERP call", async () => {
    answers({ tmsAnswers: [expired, expired, () => json(200, {}), () => json(200, {})], erpAnswer: erpRenews });
    await Promise.all([tms.get("/couriers", { signal: null }), tms.get("/settings/company", { signal: null })]);
    expect(tmsCalls()).toHaveLength(4);
    expect(erpCalls()).toHaveLength(1);
  });

  test("a call cancelled during the renewal is not sent again", async () => {
    const cancel = new AbortController();
    answers({
      tmsAnswers: [expired],
      erpAnswer: () => {
        cancel.abort();
        return erpRenews();
      },
    });
    await expect(tms.get("/couriers", { signal: cancel.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(tmsCalls()).toHaveLength(1);
  });
});

describe("tms client: the session ended and the same person signs in again", () => {
  const signInAgain = () => {
    localStorage.setItem(AUTH_TOKEN_KEY, "token-2");
    releaseRequests();
  };
  const afterTheAnswer = (next: () => void) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      next();
    };
    channel.port2.postMessage(null);
  };
  const endedAtTheErp = (): Response => {
    const again = localStorage.getItem(AUTH_TOKEN_KEY) === "token-2";
    return again ? erpRenews() : json(401, { error: "Your session has expired. Please sign in again." });
  };
  const coverThePage = (): (() => void) => onUnauthorized(() => {
    holdRequests();
    afterTheAnswer(signInAgain);
  });

  afterEach(() => {
    releaseRequests();
    window.dispatchEvent(new Event("click"));
  });

  test("a read that met the ended session loads under the new sign-in", async () => {
    const stop = coverThePage();
    answers({ tmsAnswers: [expired, () => json(200, { couriers: [] })], erpAnswer: endedAtTheErp });
    expect(await tms.get("/couriers", { signal: null })).toEqual({ couriers: [] });
    stop();
    expect(tmsCalls().map((one) => one.headers.get("Authorization"))).toEqual(["Bearer token-1", "Bearer token-2"]);
  });

  test("a read still loads when signing in took longer than the renewal may take", async () => {
    const late = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(new AbortController().signal).mockReturnValueOnce(late.signal);
    const stop = onUnauthorized(() => {
      holdRequests();
      afterTheAnswer(() => {
        late.abort(new DOMException("signal timed out", "TimeoutError"));
        signInAgain();
      });
    });
    answers({ tmsAnswers: [expired, () => json(200, { couriers: [] })], erpAnswer: endedAtTheErp });
    expect(await tms.get("/couriers", { signal: null })).toEqual({ couriers: [] });
    stop();
    timeout.mockRestore();
  });

  test("a write that met the ended session is not sent again, nor is a follow-up nobody pressed", async () => {
    const stop = coverThePage();
    answers({ tmsAnswers: [expired], erpAnswer: endedAtTheErp });
    expect((await failureOf(tms.post("/parcels", {}, { idempotencyKey: "key-1" }))).status).toBe(401);
    stop();
    expect((await failureOf(tms.post("/parcels/book", {}, { idempotencyKey: null }))).message).toContain("nothing was saved");
    expect(tmsCalls()).toHaveLength(1);
  });

  test("a question that met the ended session is asked again: it saves nothing", async () => {
    const stop = coverThePage();
    answers({ tmsAnswers: [expired, () => json(200, { fees: [] })], erpAnswer: endedAtTheErp });
    expect(await tms.ask("/parcels/fees", {})).toEqual({ fees: [] });
    stop();
    expect(tmsCalls()).toHaveLength(2);
  });

  test("a read started behind the sign-in screen waits for it", async () => {
    answers({ tmsAnswers: [() => json(200, {})], erpAnswer: erpRenews });
    holdRequests();
    const read = tms.get("/couriers", { signal: null });
    await Promise.resolve();
    expect(sent).toHaveLength(0);
    signInAgain();
    await read;
    expect(tmsCalls()[0].headers.get("Authorization")).toBe("Bearer token-2");
  });
});

describe("tms client: refusals staff can read", () => {
  test("the whole answer stays on the error, for a screen that reads more than the message", async () => {
    const answer = { error: "parcels_refused", message: "The addresses differ.", addressesDiffer: { index: 0, addresses: [] } };
    answers({ tmsAnswers: [() => json(409, answer)], erpAnswer: erpRenews });
    expect(await failureOf(tms.post("/parcels", {}, { idempotencyKey: null }))).toMatchObject({ code: "parcels_refused", answer });
  });
  test("the TMS's sentence is shown whole, also when long and with a postcode", async () => {
    const message = `${"Parcel 1 needs a phone number. ".repeat(10)}Postcode 11900 is not in Selangor.`;
    answers({ tmsAnswers: [() => json(400, { error: "invalid_body", message })], erpAnswer: erpRenews });
    expect(await failureOf(tms.post("/parcels/book", {}, { idempotencyKey: null }))).toMatchObject({ message, status: 400, code: "invalid_body", transient: false });
    expect(tmsCalls()).toHaveLength(1);
  });

  test("an answer that is not the TMS's never shows its raw text", async () => {
    answers({ tmsAnswers: [() => new Response("<html>nginx</html>", { status: 502 })], erpAnswer: erpRenews });
    const error = await failureOf(tms.get("/couriers", { signal: null }));
    expect(error.message).not.toContain("html");
    expect(error.code).toBeNull();
  });
});

describe("tms client: a write whose answer is lost", () => {
  const lost: [string, Answer][] = [
    ["the connection drops", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["it times out", () => Promise.reject(new DOMException("signal timed out", "TimeoutError"))],
    ["a gateway answers", () => new Response("Bad gateway", { status: 502 })],
    ["the answer is cut off", () => new Response('{"parc', { status: 201 })],
  ];

  test.each(lost)("%s: it is not sent again, and staff are told to check", async (_name, answer) => {
    answers({ tmsAnswers: [answer], erpAnswer: erpRenews });
    const error = await failureOf(tms.put("/settings/company", {}));
    expect(error.transient).toBe(true);
    expect(error.message).toContain("refresh and check");
    expect(failedWriteTail(error, "Nothing was changed.")).toBe("");
    expect(tmsCalls()).toHaveLength(1);
  });

  test.each([[503, "erp_unavailable"], [500, "server_error"]])("%s %s from the TMS: the write may have gone through", async (status, code) => {
    answers({ tmsAnswers: [() => json(status, { error: code, message: "Please try again." })], erpAnswer: erpRenews });
    const error = await failureOf(tms.post("/parcels", {}, { idempotencyKey: "key-1" }));
    expect(error).toMatchObject({ message: "Please try again.", code, transient: true });
    expect(failedWriteTail(error, "Nothing was changed.")).not.toContain("Nothing was changed");
  });

  test("with a key, staff may press again", async () => {
    answers({ tmsAnswers: [() => Promise.reject(new TypeError("Failed to fetch"))], erpAnswer: erpRenews });
    const error = await failureOf(tms.post("/parcels", {}, { idempotencyKey: "key-1" }));
    expect(error.message).toContain("Press the same button again");
  });
});

describe("tms client: a question that saves nothing", () => {
  test("goes as a POST without a key", async () => {
    answers({ tmsAnswers: [() => json(200, { estimates: [] })], erpAnswer: erpRenews });
    expect(await tms.ask("/parcels/fee-estimates", { courier: "SPX" })).toEqual({ estimates: [] });
    const [call] = tmsCalls();
    expect(call).toMatchObject({ path: "/api/tms/parcels/fee-estimates", method: "POST", body: '{"courier":"SPX"}' });
    expect(call.headers.has("Idempotency-Key")).toBe(false);
  });

  test("gets 120 seconds, because the courier may take over 30", async () => {
    const limit = vi.spyOn(AbortSignal, "timeout");
    answers({ tmsAnswers: [() => json(200, {})], erpAnswer: erpRenews });
    await tms.ask("/parcels/fee-estimates", {});
    expect(limit).toHaveBeenCalledWith(120_000);
    limit.mockRestore();
  });

  test.each<[string, Answer]>([
    ["the connection drops", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a gateway answers", () => new Response("Bad gateway", { status: 502 })],
    ["the TMS fails", () => json(500, { error: "server_error", message: "Please try again." })],
  ])("%s: staff are not told to check whether it saved", async (_name, answer) => {
    answers({ tmsAnswers: [answer], erpAnswer: erpRenews });
    const error = await failureOf(tms.ask("/parcels/fee-estimates", {}));
    expect(error.message).not.toMatch(/saved/);
    expect(tmsCalls()).toHaveLength(1);
  });
});

test("a key is a UUID on a browser without randomUUID, because the TMS refuses any other", () => {
  vi.stubGlobal("crypto", { getRandomValues: <T extends ArrayBufferView>(bytes: T) => globalThis.structuredClone(bytes) });
  expect(newIdempotencyKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
