import { test } from "node:test";
import assert from "node:assert/strict";
import { simpleParser } from "mailparser";
import { recipientsOf, sinceDaysFor, uidsToDownload, splitAttachments } from "./plan.mjs";

const NOW = new Date("2026-12-17T12:00:00Z");

test("the search window is the usual 3 days when the last pull was recent or never happened", () => {
  assert.equal(sinceDaysFor(null, NOW, 3, 60), 3);
  assert.equal(sinceDaysFor("not a date", NOW, 3, 60), 3);
  assert.equal(sinceDaysFor("2026-12-17T11:55:00Z", NOW, 3, 60), 3);
});

test("after an outage the window widens to cover it, up to the cap", () => {
  assert.equal(sinceDaysFor("2026-12-10T12:00:00Z", NOW, 3, 60), 8);
  assert.equal(sinceDaysFor("2026-01-01T00:00:00Z", NOW, 3, 60), 60);
});

test("only mail the ERP does not have, or mail with no Message-ID, is downloaded", () => {
  const heads = [
    { uid: 1, messageId: "<a@x.test>" },
    { uid: 2, messageId: "<b@x.test>" },
    { uid: 3, messageId: "" },
  ];
  assert.deepEqual(uidsToDownload(heads, new Set(["<a@x.test>"])), [2, 3]);
});

test("headers alone give the same routing recipients as the full mail", async () => {
  const headers =
    "Delivered-To: shared@example.test\r\nX-Gm-Original-To: staff@example.test\r\nFrom: a@sender.test\r\nTo: staff@example.test\r\nCc: other@example.test\r\nMessage-ID: <m1@sender.test>\r\nSubject: t\r\n\r\n";
  const fromHeaders = recipientsOf(await simpleParser(headers), "shared@example.test");
  const fromFull = recipientsOf(await simpleParser(`${headers}body\r\n`), "shared@example.test");
  assert.deepEqual(fromHeaders.all, ["staff@example.test", "shared@example.test", "staff@example.test", "other@example.test"]);
  assert.deepEqual(fromHeaders.all, fromFull.all);
});

test("mail with no envelope header routes on the mailbox it was pulled from", async () => {
  const r = recipientsOf(await simpleParser("From: a@sender.test\r\nTo: x@example.test\r\n\r\n"), "shared@example.test");
  assert.deepEqual(r.deliveredTo, ["shared@example.test"]);
});

test("an oversized attachment is reported as skipped instead of vanishing", () => {
  const small = { filename: "a.pdf", contentType: "application/pdf", content: Buffer.alloc(10) };
  const big = { filename: "b.pdf", content: Buffer.alloc(200) };
  const { send, skipped } = splitAttachments([small, big], 100, 1000);
  assert.deepEqual(send.map((a) => a.filename), ["a.pdf"]);
  assert.deepEqual(skipped, [{ filename: "b.pdf", sizeBytes: 200 }]);
});

test("attachments past the per-message total are skipped too", () => {
  const f = (n) => ({ filename: `${n}.bin`, content: Buffer.alloc(60) });
  const { send, skipped } = splitAttachments([f(1), f(2)], 100, 100);
  assert.equal(send.length, 1);
  assert.deepEqual(skipped, [{ filename: "2.bin", sizeBytes: 60 }]);
});
