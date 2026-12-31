import { expect, test } from "vitest";
import { bootWaits, splitOpening, type Wait } from "./pageSplit";

const request = (from: number, to: number | null, serverMs: number | null): Wait => ({ kind: "request", from, to, serverMs });
const code = (from: number, to: number | null): Wait => ({ kind: "code", from, to, serverMs: null });
const parts = (server_ms: number, network_ms: number, code_ms: number) => ({ server_ms, network_ms, code_ms });

test("a request is our server's time, and the road for the rest of its wait", () => {
  expect(splitOpening([request(100, 1100, 300)], 0, 1200)).toEqual(parts(300, 700, 0));
});

test("waits that overlap are counted once: server, then code, then network", () => {
  const two = [request(0, 1000, 400), request(0, 1000, 400)];
  expect(splitOpening(two, 0, 1000)).toEqual(parts(400, 600, 0));
  expect(splitOpening([request(0, 1000, 400), code(0, 500)], 0, 1000)).toEqual(parts(400, 300, 300));
});

test("only the time of the opening counts", () => {
  expect(splitOpening([code(0, 5000)], 1000, 3000)).toEqual(parts(0, 0, 2000));
  expect(splitOpening([request(5000, 6000, 10)], 1000, 3000)).toEqual(parts(0, 0, 0));
});

test("a request without an answer blames nobody, and code still on its way counts as code", () => {
  expect(splitOpening([request(0, null, null), request(0, 900, null)], 0, 1000)).toEqual(parts(0, 0, 0));
  expect(splitOpening([code(200, null)], 0, 1000)).toEqual(parts(0, 0, 800));
});

test("a server time longer than the wait is cut to the wait, and the parts never pass the whole", () => {
  expect(splitOpening([request(0, 100, 5000)], 0, 100)).toEqual(parts(100, 0, 0));
  const waits = Array.from({ length: 60 }, (_, i) => (i % 3 ? request(i * 7.3, i * 31.7 + 90.1, i * 5.9) : code(i * 11.1, i * 13.3 + 40)));
  const { server_ms, network_ms, code_ms } = splitOpening(waits, 10, 1500);
  expect(server_ms + network_ms + code_ms).toBeLessThanOrEqual(1490);
  expect(server_ms + network_ms + code_ms).toBeGreaterThan(1400);
});

test("a first screen starts with the connection, the page and its program files, not pictures or other sites", () => {
  const entry = (name: string, startTime: number, responseEnd: number) => ({ name, startTime, requestStart: startTime, responseEnd });
  const files = [entry("https://erp.test/assets3/a-12345678.js", 300, 900), entry("https://erp.test/logo.png", 900, 1500), entry("https://other.test/x.js", 900, 1500)];
  const waits = bootWaits({ ...entry("https://erp.test/", 0, 300), requestStart: 200 }, files, "https://erp.test");
  expect(splitOpening(waits, 0, 2000)).toEqual(parts(0, 200, 700));
  expect(bootWaits(undefined, [], "https://erp.test")).toEqual([]);
});
