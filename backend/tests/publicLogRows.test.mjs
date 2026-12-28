import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "vitest";
import assert from "node:assert/strict";

const lib = pathToFileURL(fileURLToPath(new URL("../scripts/lib/public-log-rows.mjs", import.meta.url))).href;
const run = (env) =>
  execFileSync(process.execPath, ["--input-type=module", "-e", `const { detail } = await import(${JSON.stringify(lib)}); detail("ZZ-DOC-1");`], {
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
  });

test("in Actions a row line goes to the rows file and the log gets a count", () => {
  const file = join(mkdtempSync(join(tmpdir(), "rows-")), "rows.txt");
  const log = run({ GITHUB_ACTIONS: "true", ROWS_FILE: file });
  assert.ok(!log.includes("ZZ-DOC-1"));
  assert.match(log, /1 row line/);
  assert.equal(readFileSync(file, "utf8"), "ZZ-DOC-1\n");
});

test("on the operator's own machine it prints", () => {
  assert.equal(run({}), "ZZ-DOC-1\n");
});
