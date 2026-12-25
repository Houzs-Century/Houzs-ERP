import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serverCaughtUp } from "./lib/server-caught-up.mjs";

const order = ["old", "mid", "new"];
const caughtUp = (live, sha, changed = false) =>
  serverCaughtUp({
    live,
    sha,
    isAncestor: (a, b) => order.includes(a) && order.includes(b) && order.indexOf(a) <= order.indexOf(b),
    serverChanged: () => changed,
  });

test("the server is ready only when nothing it is built from is unreleased", () => {
  assert.equal(caughtUp("mid", "mid"), true);
  assert.equal(caughtUp("new", "mid"), true, "a later release");
  assert.equal(caughtUp("old", "mid", false), true, "older, but no server change since");
  assert.equal(caughtUp("old", "mid", true), false);
  assert.equal(caughtUp(null, "mid"), false, "unreadable answer");
  assert.equal(caughtUp("elsewhere", "mid"), false, "a commit this repository cannot place");
});

test("the till waits for the server before it publishes", () => {
  const workflow = readFileSync(new URL("../.github/workflows/deploy-pos.yml", import.meta.url), "utf8");
  const wait = workflow.indexOf("node scripts/wait-for-server.mjs");
  assert.ok(wait > 0 && wait < workflow.indexOf("pages deploy"));
  assert.match(workflow, /fetch-depth: 0/);
});
