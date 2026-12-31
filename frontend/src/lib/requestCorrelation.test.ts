import { describe, expect, it, vi } from "vitest";
import { correlateError, requestIdFromError, countAsRequest, correlatedFetch } from "./requestCorrelation";
import { serverTimeOf } from "./pageSplit";
import { onRequestStarted } from "./requestMeter";
import { afterTheScreen } from "./sideRequests";

const ID = "abcdef0123456789";

describe("correlateError", () => {
  it("preserves a DOMException's name (jsdom does not make it an Error)", () => {
    const abort = new DOMException("Aborted", "AbortError");
    const correlated = correlateError(abort, ID);

    expect(correlated).toBe(abort);
    expect(correlated.name).toBe("AbortError");
    expect(requestIdFromError(correlated)).toBe(ID);
  });

  it("preserves a plain Error's identity and cause", () => {
    const cause = new Error("root");
    const original = new Error("boom", { cause });
    const correlated = correlateError(original, ID);

    expect(correlated).toBe(original);
    expect(correlated.cause).toBe(cause);
    expect(requestIdFromError(correlated)).toBe(ID);
  });

  it("still wraps a non-error throw so callers always get an Error", () => {
    const correlated = correlateError("just a string", ID);
    expect(correlated).toBeInstanceOf(Error);
    expect(correlated.message).toBe("just a string");
    expect(requestIdFromError(correlated)).toBe(ID);
  });

  it("returns the error untouched when there is no usable id", () => {
    const abort = new DOMException("Aborted", "AbortError");
    const correlated = correlateError(abort, "not a valid id!!");
    expect(correlated).toBe(abort);
    expect(requestIdFromError(correlated)).toBeUndefined();
  });
});

describe("what the page timer counts", () => {
  it("counts a request of the screen, not one asked for beside it", async () => {
    let started = 0, ended = 0;
    onRequestStarted(() => { started += 1; return () => { ended += 1; }; });
    const ask = async () => { const over = countAsRequest("request"); await Promise.resolve(); over(null); return "answer"; };
    await expect(afterTheScreen(ask)).resolves.toBe("answer");
    expect([started, ended]).toEqual([0, 0]);
    await ask();
    expect([started, ended]).toEqual([1, 1]);
  });
});

describe("how long our server took", () => {
  const answer = (timing?: string) => new Response("{}", { headers: timing ? { "Server-Timing": timing } : {} });

  it("takes the whole time behind the API address, else the backend's own count, else nothing", () => {
    expect(serverTimeOf('app;dur=9, s-db-sql;dur=9;desc="1x", edge;dur=61')).toBe(61);
    expect(serverTimeOf('app;dur=9, s-app;dur=700;desc="1x"')).toBe(9);
    expect(serverTimeOf("cfExtPri")).toBeNull();
    expect(serverTimeOf(null)).toBeNull();
  });

  it("is handed to the page timer with the answer, and a failed request has none", async () => {
    const heard: (string | null)[] = [];
    onRequestStarted(() => (timing) => heard.push(timing));
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/fails")) throw new Error("offline");
      return answer("app;dur=12");
    });
    await correlatedFetch("/api/assr");
    await expect(correlatedFetch("/api/fails")).rejects.toThrow("offline");
    vi.unstubAllGlobals();
    expect(heard).toEqual(["app;dur=12", null]);
  });

  it("is not told for a request sent again after a release, so that wait is not called the network's", async () => {
    const heard: (string | null)[] = [];
    onRequestStarted(() => (timing) => heard.push(timing));
    let asked = 0;
    vi.stubGlobal("fetch", async () => {
      asked += 1;
      return asked === 1 ? new Response("Deployment Not Found", { status: 404, headers: { "Content-Type": "text/html" } }) : answer("edge;dur=50");
    });
    await correlatedFetch("/api/assr");
    vi.unstubAllGlobals();
    expect([asked, heard]).toEqual([2, [null]]);
  });
});
