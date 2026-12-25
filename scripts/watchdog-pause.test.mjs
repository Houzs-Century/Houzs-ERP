import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decidePause, MAX_PAUSE_MS } from "./lib/watchdog-pause.mjs";

const now = Date.parse("2030-01-10T00:00:00Z");
const hour = 60 * 60 * 1000;
const decide = (value, firstSeen = null, at = now) => decidePause({ value, firstSeen, now: at });

test("a time ahead pauses until then", () => {
  assert.deepEqual(decide("2030-01-10T02:00:00Z"), { paused: true, until: now + 2 * hour, problem: null });
  assert.equal(decide("2030-01-10T10:00+08:00").until, now + 2 * hour);
});

test("a past time and an empty value do not pause", () => {
  assert.equal(decide("2030-01-09T23:00:00Z").paused, false);
  for (const value of ["", "  ", undefined]) assert.deepEqual(decide(value), { paused: false, until: null, problem: null });
});

test("an unreadable value does not pause and says why", () => {
  for (const value of ["tomorrow", "2030-01-10", "2030-01-10T02:00:00", "true", "2030-13-40T02:00:00Z"]) {
    const d = decide(value);
    assert.equal(d.paused, false, value);
    assert.ok(d.problem, value);
  }
});

test("a later time counts as 24 hours and does not slide", () => {
  const far = "2031-01-01T00:00:00Z";
  assert.equal(decide(far).until, now + MAX_PAUSE_MS);
  assert.equal(decide(far, now, now + 23 * hour).paused, true);
  assert.equal(decide(far, now, now + 23 * hour).until, now + MAX_PAUSE_MS);
  assert.equal(decide(far, now, now + 25 * hour).paused, false);
});

test("the watchdog asks before it compares or redeploys", () => {
  const workflow = readFileSync(new URL("../.github/workflows/deploy-watchdog.yml", import.meta.url), "utf8");
  const ask = workflow.indexOf("node scripts/watchdog-pause.mjs");
  assert.ok(ask > 0 && ask < workflow.indexOf("gh workflow run deploy.yml"));
  assert.match(workflow, /if: steps\.pause\.outputs\.paused != 'true'/);
  assert.match(workflow, /key: watchdog-pause-\$\{\{ steps\.value\.outputs\.key \}\}/);
});
