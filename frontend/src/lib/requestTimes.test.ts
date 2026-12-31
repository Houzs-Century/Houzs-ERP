import { expect, test } from "vitest";
import { createPageSpeed } from "./pageSpeed";
import { requestPattern, type RequestTimes } from "./requestTimes";

const HOME = "https://erp.example";
const API = "https://api.example";
const entry = (path: string, duration: number, changes = {}) => ({ name: `${API}${path}`, initiatorType: "fetch", startTime: 100, duration, responseStatus: 200, ...changes });

function rig() {
  const sent: { rows: unknown[]; requests: RequestTimes | null }[] = [];
  const clock = { ms: 0 };
  const speed = createPageSpeed({ earlier: [],
    send: (rows, _leaving, requests) => sent.push({ rows, requests }),
    isPhone: () => false,
    now: () => clock.ms,
    afterPaint: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
    ownOrigin: HOME,
  });
  return { speed, sent, clock };
}

test("only an address pattern leaves the browser, and only for our own servers", () => {
  expect(requestPattern(`${API}/api/scm/mfg-sales-orders/SO-2612-001?search=Tan`, HOME)).toBe("/api/scm/mfg-sales-orders/:id");
  expect(requestPattern(`${API}/api/scm/customers/a%40b.example`, HOME)).toBe("/api/scm/customers/:id");
  expect(requestPattern("https://maps.example/tiles/1", HOME)).toBeNull();
  expect(requestPattern(`${HOME}/assets/index-abc.js`, HOME)).toBeNull();
  expect(requestPattern(`${API}/api/page-speed`, HOME)).toBeNull();
});

test("every request counts, slow and failed ones are named by the page they were asked from", () => {
  const { speed, sent, clock } = rig();
  speed.openPage("/first");
  clock.ms = 1000;
  speed.openPage("/second");
  speed.noteRequest(entry("/api/a/1", 3000, { startTime: 900 }));
  speed.noteRequest(entry("/api/b", 1600, { startTime: 1200 }));
  speed.noteRequest(entry("/api/c", 40, { startTime: 1200, responseStatus: 503 }));
  speed.noteRequest(entry("/api/d", 40, { startTime: 1200, responseStatus: 403 }));
  speed.noteRequest(entry("/api/e", 3_600_000, { startTime: 1200 }));
  speed.flush(false);
  expect(sent).toEqual([{ rows: [], requests: { n: 4, over_1500: 2, over_2000: 1, failed_n: 1, slow: [
    { page: "/first", device: "desktop", path: "/api/a/:id", slow_n: 1, failed_n: 0, worst_ms: 3000 },
    { page: "/second", device: "desktop", path: "/api/c", slow_n: 0, failed_n: 1, worst_ms: 40 },
  ] } }]);
  speed.flush(false);
  expect(sent).toHaveLength(1);
});
