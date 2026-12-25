import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decideScreenRelease } from "./lib/release-gate.mjs";

const RESULTS = ["success", "failure", "cancelled", "skipped"];
const base = {
  changes: "success",
  serverNeeded: true,
  server: "success",
  screensTests: "success",
  screensRelease: "true",
  eventName: "push",
  override: false,
};
const decide = (over) => decideScreenRelease({ ...base, ...over });

test("every server result, needed or not", () => {
  for (const server of RESULTS) {
    for (const serverNeeded of [true, false]) {
      const released = server === "success" || (server === "skipped" && !serverNeeded);
      const d = decide({ server, serverNeeded });
      assert.deepEqual([d.publish, d.serverReleased, d.fail], [released, released, !released], `${server} needed=${serverNeeded}`);
    }
  }
});

test("a server that was not released is red even with no new screens", () => {
  for (const server of ["failure", "cancelled", "skipped"]) {
    const d = decide({ server, screensRelease: "false", screensTests: "skipped" });
    assert.deepEqual([d.publish, d.fail], [false, true], server);
  }
  const idle = decide({ serverNeeded: false, server: "skipped", screensRelease: "false", screensTests: "skipped" });
  assert.deepEqual([idle.publish, idle.fail], [false, false], "nothing to do is not a failure");
});

test("a failed change check or failed screen tests publish nothing", () => {
  for (const result of ["failure", "cancelled", "skipped"]) {
    assert.equal(decide({ changes: result, server: "skipped" }).publish, false, `changes ${result}`);
    const d = decide({ screensTests: result });
    assert.deepEqual([d.publish, d.fail], [false, true], `tests ${result}`);
  }
});

test("only a manual run that chose it publishes past an unreleased server", () => {
  for (const server of ["failure", "cancelled", "skipped"]) {
    const d = decide({ server, eventName: "workflow_dispatch", override: true });
    assert.deepEqual([d.publish, d.serverReleased, d.fail], [true, false, false], server);
  }
  assert.equal(decide({ server: "failure", override: true }).publish, false, "a push cannot choose it");
  assert.equal(decide({ server: "failure", eventName: "workflow_dispatch" }).publish, false, "off by default");
  assert.equal(decide({ server: "failure", eventName: "workflow_dispatch", override: true, screensTests: "failure" }).publish, false);
});

const workflow = readFileSync(new URL("../.github/workflows/deploy.yml", import.meta.url), "utf8");
const job = (name) => {
  const body = workflow.split(new RegExp(`^  ${name}:\\n`, "m"))[1];
  assert.ok(body, `job ${name}`);
  return body.split(/^  [a-z][a-z-]*:\n/m)[0];
};

test("deploy.yml routes the screens through the gate", () => {
  const gate = job("screens-gate");
  assert.match(gate, /needs: \[changes, backend, frontend-tests\]/);
  assert.match(gate, /if: \$\{\{ !cancelled\(\) && github\.ref == 'refs\/heads\/main' \}\}/);
  assert.match(gate, /node scripts\/release-gate\.mjs/);
  const screens = job("frontend");
  assert.match(screens, /needs: \[changes, frontend-tests, screens-gate\]/);
  assert.match(screens, /if: \$\{\{ !cancelled\(\) && github\.ref == 'refs\/heads\/main' && needs\.screens-gate\.outputs\.publish == 'true' \}\}/);
  assert.ok(job("backend").includes("needs.changes.outputs.backend == 'true' || needs.changes.outputs.last_backend_sha == ''"));
});

test("an unreleased server still opens the release issue", () => {
  const notify = job("notify-failed-release");
  assert.match(notify, /needs\.screens-gate\.result == 'failure'/);
  assert.match(notify, /needs\.screens-gate\.outputs\.server_released == 'false'/);
});
