import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { maskAddress, redactAddresses, attachmentLabel } from "./log-safe.mjs";

test("a mailbox is logged as two initials, never the address", () => {
  assert.equal(maskAddress("dept@example.test"), "d***@e***");
  assert.equal(maskAddress(""), "(mailbox)");
  assert.equal(maskAddress("not-an-address"), "(mailbox)");
});

test("addresses inside an error message are masked", () => {
  const out = redactAddresses("ERP POST 400 bad recipient someone@example.test, other@example.org");
  assert.equal(out, "ERP POST 400 bad recipient s***@e***, o***@e***");
});

test("an attachment is logged by extension, never by file name", () => {
  assert.equal(attachmentLabel("Jane Doe Passport.PDF"), ".pdf file");
  assert.equal(attachmentLabel("no extension"), "file");
});

test("sync.mjs never writes a raw mailbox, file name or error text to the public run log", () => {
  const src = readFileSync(new URL("./sync.mjs", import.meta.url), "utf8");
  const logLines = src.split("\n").filter((l) => /console\.(log|warn|error)\(|^\s+`/.test(l));
  for (const l of logLines) {
    assert.doesNotMatch(l, /\$\{(imapUser|account\.user|filename)\}/, l);
    assert.doesNotMatch(l, /\$\{ACCOUNTS\.map\(\(a\) => a\.user\)/, l);
  }
  const rawErrors = src.split("(e && e.message) || e").length - 1;
  const redactedErrors = src.split("redactAddresses((e && e.message) || e)").length - 1;
  assert.ok(rawErrors > 0);
  assert.equal(rawErrors, redactedErrors);
});
