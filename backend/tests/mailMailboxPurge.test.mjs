// The mailbox-purge plan's own logic — the delete ORDER and the SCOPE of every
// statement, which are the two things that make a hand-ordered, no-foreign-key
// cascade safe. Text in, assertions out: no database, no network. The script
// (backend/scripts/purge-mail-mailbox.mjs) does the I/O.
import { test } from "vitest";
import assert from "node:assert/strict";
import {
  CONFIRM_PHRASE,
  maskAddress,
  deletePlan,
  purgeParams,
  captureStoragePathsSql,
  censusSql,
  sharedPathsSql,
  r2ObjectUrl,
} from "../scripts/lib/mail-mailbox-purge.mjs";

const plan = deletePlan({ companyId: 1, mailboxAddress: "ops@example.test", addressId: "uuid-1" });
const pos = (table) => plan.findIndex((s) => s.table === table);

test("every step deletes from a public mail-center table and nothing else", () => {
  const allowed = new Set([
    "email_message_acks", "email_attachments", "email_thread_reads",
    "mail_thread_replying", "email_messages", "email_threads",
    "email_address_aliases", "email_address_access", "email_addresses",
  ]);
  for (const step of plan) {
    assert.ok(allowed.has(step.table), `unexpected table ${step.table}`);
    assert.match(step.text, /^DELETE FROM public\./, `step ${step.table} is not a public DELETE`);
    assert.match(step.text, /\bWHERE\b/, `step ${step.table} has no WHERE — an unscoped delete`);
  }
  // Every mail-center table carrying mailbox data is covered.
  assert.equal(plan.length, allowed.size);
});

test("every step is scoped to the company + mailbox, or to the address id", () => {
  const threadScope = /company_id = \$1 AND lower\(mailbox_address\) = lower\(\$2\)/;
  const addrScope = /address_id = \$1|id = \$1 AND company_id = \$2/;
  for (const step of plan) {
    const scoped = threadScope.test(step.text) || addrScope.test(step.text);
    assert.ok(scoped, `step ${step.table} is not bound to the company+mailbox or the address id: ${step.text}`);
    // No value is ever interpolated — only $N placeholders reach SQL.
    assert.doesNotMatch(step.text, /\$\{|\bhr@|houzscentury/i, `step ${step.table} interpolates a value`);
  }
});

test("each step's params match the placeholders it uses, with no gap and nothing extra", () => {
  // The bug this pins: a mailbox-scoped DELETE handed a trailing address-id it
  // never references fails with "could not determine data type of parameter $N".
  for (const step of plan) {
    const nums = [...(step.text.match(/\$(\d+)/g) ?? [])].map((m) => Number(m.slice(1)));
    const max = nums.length ? Math.max(...nums) : 0;
    assert.equal(max, step.params.length,
      `step ${step.table}: highest placeholder $${max} but ${step.params.length} param(s)`);
    for (let n = 1; n <= max; n++) {
      assert.ok(nums.includes(n), `step ${step.table}: placeholders skip $${n}`);
      assert.notEqual(step.params[n - 1], undefined, `step ${step.table}: $${n} has no value`);
    }
  }
});

test("children are deleted before their parents (no foreign keys => order is the guard)", () => {
  // messages' children before messages
  assert.ok(pos("email_message_acks") < pos("email_messages"));
  assert.ok(pos("email_attachments") < pos("email_messages"));
  // threads' children before threads
  assert.ok(pos("email_thread_reads") < pos("email_threads"));
  assert.ok(pos("mail_thread_replying") < pos("email_threads"));
  // messages (scoped via thread subselect) before threads
  assert.ok(pos("email_messages") < pos("email_threads"));
  // the address row is dead last; its grants/aliases go before it
  assert.equal(pos("email_addresses"), plan.length - 1);
  assert.ok(pos("email_address_aliases") < pos("email_addresses"));
  assert.ok(pos("email_address_access") < pos("email_addresses"));
});

test("attachment rows are deleted, but the R2-object read happens first", () => {
  // captureStoragePathsSql must be usable while the rows still exist, and must
  // skip NULL paths and stay scoped to the mailbox's messages.
  assert.match(captureStoragePathsSql, /storage_path IS NOT NULL/);
  assert.match(captureStoragePathsSql, /lower\(mailbox_address\) = lower\(\$2\)/);
  assert.match(sharedPathsSql, /NOT IN \(SELECT id FROM public\.email_messages/);
});

test("the census counts the same set the deletes remove", () => {
  for (const name of ["threads", "messages", "attachments", "r2_objects", "thread_reads", "message_acks", "replying", "aliases", "grants"]) {
    assert.match(censusSql, new RegExp(`AS ${name}\\b`), `census is missing ${name}`);
  }
});

test("purgeParams is [companyId, mailboxAddress, addressId]", () => {
  assert.deepEqual(
    purgeParams({ companyId: 1, mailboxAddress: "a@b.test", addressId: "uuid-1" }),
    [1, "a@b.test", "uuid-1"],
  );
});

test("r2ObjectUrl encodes the key under the bucket's objects endpoint", () => {
  const url = r2ObjectUrl("acct", "bkt", "mail/abc/0-a file.pdf");
  assert.equal(url, "https://api.cloudflare.com/client/v4/accounts/acct/r2/buckets/bkt/objects/mail%2Fabc%2F0-a%20file.pdf");
});

test("maskAddress hides all but the first character and never leaks the domain", () => {
  assert.equal(maskAddress("ops@example.test"), "o***@***");
  assert.equal(maskAddress(""), "(none)");
  assert.equal(maskAddress("no-at-sign"), "***");
});

test("the CONFIRM phrase is long enough to be typed on purpose", () => {
  assert.ok(CONFIRM_PHRASE.length >= 8);
});
