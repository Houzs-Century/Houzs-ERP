import { test } from "node:test";
import assert from "node:assert/strict";
import { simpleParser } from "mailparser";
import {
  failedKey,
  retryUids,
  stillFailed,
  recipientsOf,
  sinceDaysFor,
  uidsToDownload,
  splitAttachments,
  parseFolderList,
  foldersToRead,
  notYetSeen,
} from "./plan.mjs";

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

test("the extra-folder setting splits on commas and drops blanks", () => {
  assert.deepEqual(parseFolderList("ERP"), ["ERP"]);
  assert.deepEqual(parseFolderList(" ERP , Suppliers ,, "), ["ERP", "Suppliers"]);
  assert.deepEqual(parseFolderList(""), []);
  assert.deepEqual(parseFolderList(undefined), []);
});

test("the inbox is always read; a label is read only on an account that has it", () => {
  assert.deepEqual(foldersToRead("INBOX", ["ERP"], ["INBOX", "[Gmail]/Sent Mail", "ERP"]), ["INBOX", "ERP"]);
  assert.deepEqual(foldersToRead("INBOX", ["ERP"], ["INBOX", "[Gmail]/Sent Mail"]), ["INBOX"]);
});

test("a label is matched whatever its case, spelled as the server spells it, and read once", () => {
  assert.deepEqual(foldersToRead("INBOX", ["erp", "ERP", "inbox"], ["INBOX", "Erp"]), ["INBOX", "Erp"]);
});

test("a mail sitting in both the inbox and the label is taken once per run", () => {
  const seen = new Set();
  const inbox = notYetSeen([{ uid: 1, messageId: "<a@example.test>" }, { uid: 2, messageId: "<b@example.test>" }], seen);
  const label = notYetSeen([{ uid: 9, messageId: "<b@example.test>" }, { uid: 10, messageId: "<c@example.test>" }], seen);
  assert.deepEqual(inbox.map((h) => h.uid), [1, 2]);
  assert.deepEqual(label.map((h) => h.uid), [10]);
});

test("a mail without a Message-ID is never dropped as a repeat", () => {
  const seen = new Set();
  notYetSeen([{ uid: 1, messageId: "" }], seen);
  assert.deepEqual(notYetSeen([{ uid: 5, messageId: "" }], seen).map((h) => h.uid), [5]);
});

test("a mail that could not be saved is asked for again by its number, in its own folder only", () => {
  const keys = [failedKey("INBOX", "7", 41), failedKey("ERP", "7", 42), failedKey("INBOX", "6", 43), "INBOX|7|x", null];
  assert.deepEqual(retryUids(keys, "INBOX", "7"), [41]);
  assert.deepEqual(retryUids(keys, "ERP", "7"), [42]);
  assert.deepEqual(retryUids([], "INBOX", "7"), []);
});

test("a mail that was never saved and can no longer be found stays on the list", () => {
  const before = ["INBOX|7|41", "INBOX|6|43", "ERP|7|42"];
  assert.deepEqual(stillFailed(["INBOX|7|50"], before, new Set(["INBOX|7|41", "INBOX|7|50"])), ["INBOX|6|43", "ERP|7|42", "INBOX|7|50"]);
  assert.deepEqual(stillFailed([], ["INBOX|7|41"], new Set(["INBOX|7|41"])), []);
});
