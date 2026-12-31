import { describe, expect, it } from "vitest";
import { correlateError, requestIdFromError, countAsRequest, onRequestStarted } from "./requestCorrelation";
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
    const ask = async () => { const over = countAsRequest(); await Promise.resolve(); over(); return "answer"; };
    await expect(afterTheScreen(ask)).resolves.toBe("answer");
    expect([started, ended]).toEqual([0, 0]);
    await ask();
    expect([started, ended]).toEqual([1, 1]);
  });
});
