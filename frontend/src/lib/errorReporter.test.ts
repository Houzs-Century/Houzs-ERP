import { describe, expect, test } from "vitest";
import { formatReportedStack, isExtensionOnly, normalizeApiPath } from "./errorReporter";

describe("request telemetry signature stability", () => {
  test("collapses numeric ids so one endpoint is one signature", () => {
    expect(normalizeApiPath("/api/assr/1435")).toBe("/api/assr/:id");
    expect(normalizeApiPath("/api/assr/1435")).toBe(normalizeApiPath("/api/assr/9999"));
  });

  test("collapses uuid segments", () => {
    const a = normalizeApiPath("/api/scm/grns/01a88527-47b3-468c-95d0-c291d895340b");
    const b = normalizeApiPath("/api/scm/grns/cef691dd-1111-2222-3333-444455556666");
    expect(a).toBe("/api/scm/grns/:id");
    expect(a).toBe(b);
  });

  test("drops the query string — filters must not multiply signatures", () => {
    expect(normalizeApiPath("/api/assr?page=1&per_page=50&stage=review")).toBe("/api/assr");
    expect(normalizeApiPath("/api/assr?page=2")).toBe(normalizeApiPath("/api/assr?page=7"));
  });

  test("keeps genuinely different endpoints apart", () => {
    expect(normalizeApiPath("/api/assr/1435")).not.toBe(normalizeApiPath("/api/users/1435"));
    expect(normalizeApiPath("/api/scm/grns")).not.toBe(normalizeApiPath("/api/scm/purchase-invoices"));
  });

  test("leaves a non-id path segment alone", () => {
    expect(normalizeApiPath("/api/assr/lookups/issue-categories")).toBe(
      "/api/assr/lookups/issue-categories",
    );
    expect(normalizeApiPath("/api/assr/summary")).toBe("/api/assr/summary");
  });
});

describe("error reporter request correlation", () => {
  test("keeps a valid request id suffix while strictly capping the stack", () => {
    const requestId = "a".repeat(64);
    const error = Object.assign(new Error("boom"), {
      requestId,
      stack: "s".repeat(5_000),
    });

    const reported = formatReportedStack(error);

    expect(reported).toHaveLength(4_000);
    expect(reported).toMatch(new RegExp(`\\nRequest-Id: ${requestId}$`));
  });

  test("ignores an oversized request id and still strictly caps the stack", () => {
    const error = Object.assign(new Error("boom"), {
      requestId: "x".repeat(10_000),
      stack: "s".repeat(5_000),
    });

    const reported = formatReportedStack(error);

    expect(reported).toHaveLength(4_000);
    expect(reported).not.toContain("Request-Id:");
  });
});

describe("a browser extension's own failures", () => {
  const ext = [
    "TypeError: Cannot read properties of undefined (reading 'M_ID')",
    "    at h (chrome-extension://abc/executors/200.js:1:761)",
    "    at C (chrome-extension://abc/executors/200.js:1:1442)",
  ].join("\n");

  test("a stack wholly inside an extension is not reported as ours", () => {
    expect(isExtensionOnly(ext)).toBe(true);
  });

  test("one frame of this app keeps the report", () => {
    expect(isExtensionOnly(`${ext}\n    at z (https://erp.example.com/assets3/app.js:2:30)`)).toBe(false);
  });

  test("no stack is reported", () => {
    expect(isExtensionOnly(undefined)).toBe(false);
    expect(isExtensionOnly("Error: x")).toBe(false);
  });
});
