#!/usr/bin/env node
/* Permanently remove ONE Mail Center shared mailbox from the ERP — the address
   row, every thread, message and attachment under it, its access grants and
   aliases, the per-thread read / ack / "replying" rows that hang off those ids,
   and the attachments' objects in R2 (POD_BUCKET, bucket houzs-erp).

   This is the ERP's copy only. The real inbox lives in a separate Google
   Workspace account; nothing here touches Google, and mail already pulled is
   gone from the ERP but still sits in that Google account.

   WHICH MAILBOX. Named by ADDRESS_ID — the public.email_addresses.id (a random
   uuid), so the real address is never written into this PUBLIC repo. The script
   reads the address and company_id from that row and scopes EVERYTHING to
   `company_id = <that> AND lower(email_threads.mailbox_address) = lower(<that
   address>)`, plus `address_id = <ADDRESS_ID>` for the grant / alias / address
   rows. The service-role client bypasses RLS, so this company predicate IS the
   boundary (CLAUDE.md). The address is masked in every log line.

   SAFETY. Turn the mailbox OFF in the ERP first (Team -> Mailboxes -> Active
   off): apply refuses while email_addresses.active <> 0 unless ALLOW_ACTIVE=1.
   An R2 object shared with any NON-mailbox attachment row is detected and left
   alone. The DB deletes run in one transaction, child-before-parent (the
   mail-center tables have NO foreign keys, so nothing cascades — order is the
   only thing that keeps a child row from being orphaned).

   ── DB WRITE AND R2 DELETE ARE SEPARABLE ──────────────────────────────────
   The DB write needs the WRITING DATABASE_URL, which lives only in the Actions
   runner ("Run a backend script on production"); the operator machine's DSN is
   read-only. R2 deletion needs a Cloudflare token with R2 Object DELETE on the
   bucket. The runner passes CLOUDFLARE_API_TOKEN, but this PUBLIC repo's R2
   tokens are deliberately kept out of Actions secrets (see
   prune-dead-line-photo-keys.mjs), and whether that token may DELETE is not
   guaranteed. So the two halves can run apart:

     MODE=apply CONFIRM=... ADDRESS_ID=...            full purge: R2 then DB, one
                                                      run, where a token exists.
     R2_ONLY=1 ADDRESS_ID=...  (read-only DSN + R2 token, e.g. owner's machine)
                                                      delete ONLY the R2 objects,
                                                      read live from the DB.
     MODE=apply CONFIRM=... ADDRESS_ID=... R2_SKIP=1  DB only (the runner); the
                                                      R2 objects must already be
                                                      gone via an R2_ONLY run
                                                      BEFORE this, or be deleted
                                                      after from R2_KEYS_OUT.

   When they run apart, do R2_ONLY FIRST — once the DB rows are gone, nothing
   names the objects. R2_KEYS_OUT=<file> writes the captured keys so a later R2
   cleanup is possible even if DB went first; R2_KEYS_IN=<file> feeds them to an
   R2_ONLY run without touching the DB.

   MODE=plan (default) reads and reports a census; writes and deletes nothing.

   RE-RUN: inert. Keyed on the mailbox address row — once ADDRESS_ID no longer
   resolves to an email_addresses row, there is nothing to scope by and the
   script reports "already purged" and does nothing. A second R2 delete of an
   already-absent key is a no-op the verify treats as success.

   Env:
     ADDRESS_ID    public.email_addresses.id of the mailbox (required unless
                   R2_ONLY with R2_KEYS_IN)
     MODE          plan (default) | apply
     CONFIRM       required on apply: the phrase in lib/mail-mailbox-purge.mjs
     ALLOW_ACTIVE  1 = allow apply while the mailbox is still Active (default no)
     R2_SKIP       1 = do the DB deletes only, leave R2 untouched
     R2_ONLY       1 = delete only the R2 objects, make no DB change
     R2_KEYS_OUT   file to write the captured R2 keys to (durable handoff)
     R2_KEYS_IN    R2_ONLY only: read keys from this file instead of the DB
     R2_API_TOKEN  Cloudflare token with R2 Object DELETE — used, never printed
     R2_TOKEN_FILE fallback token file (default the owner's Desktop .r2-token.txt)
     CLOUDFLARE_API_TOKEN  last-resort token (what the Actions runner supplies)
     R2_ACCOUNT_ID default 816e457307d7fa0491c2a08a72ad5dcd (the company account)
     R2_BUCKET     default houzs-erp
     DATABASE_URL  required unless R2_ONLY with R2_KEYS_IN
*/
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import postgres from "postgres";
import { verifyKeyAbsent } from "./lib/r2-object-index.mjs";
import {
  CONFIRM_PHRASE,
  R2_ACCOUNT_DEFAULT,
  R2_BUCKET_DEFAULT,
  maskAddress,
  deletePlan,
  purgeParams,
  captureStoragePathsSql,
  censusSql,
  sharedPathsSql,
  r2ObjectUrl,
} from "./lib/mail-mailbox-purge.mjs";

const DSN = process.env.DATABASE_URL;
const ADDRESS_ID = process.env.ADDRESS_ID || "";
const APPLY = (process.env.MODE || "plan").toLowerCase() === "apply";
const ALLOW_ACTIVE = process.env.ALLOW_ACTIVE === "1";
const R2_SKIP = process.env.R2_SKIP === "1";
const R2_ONLY = process.env.R2_ONLY === "1";
const R2_KEYS_OUT = process.env.R2_KEYS_OUT || "";
const R2_KEYS_IN = process.env.R2_KEYS_IN || "";
const R2_ACCOUNT = process.env.R2_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || R2_ACCOUNT_DEFAULT;
const R2_BUCKET = process.env.R2_BUCKET || R2_BUCKET_DEFAULT;
const R2_TOKEN_FILE = process.env.R2_TOKEN_FILE || "C:\\Users\\User\\Desktop\\.r2-token.txt";

const note = (m = "") => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);
const die = (m, code = 2) => { bad(m); process.exit(code); };

if (APPLY && !R2_ONLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  die(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}" — nothing was deleted.`);
}

/* The R2 credential: preferred env, then the owner's token file, then the
   runner's generic Cloudflare token. Read into memory, never logged. */
let R2_TOKEN = null;
let R2_TOKEN_SOURCE = "";
function resolveR2Token() {
  if (process.env.R2_API_TOKEN) { R2_TOKEN = process.env.R2_API_TOKEN; R2_TOKEN_SOURCE = "R2_API_TOKEN"; return true; }
  if (existsSync(R2_TOKEN_FILE)) {
    const t = readFileSync(R2_TOKEN_FILE, "utf8").trim();
    if (t && !/\s/.test(t)) { R2_TOKEN = t; R2_TOKEN_SOURCE = "R2_TOKEN_FILE"; return true; }
  }
  if (process.env.CLOUDFLARE_API_TOKEN) { R2_TOKEN = process.env.CLOUDFLARE_API_TOKEN; R2_TOKEN_SOURCE = "CLOUDFLARE_API_TOKEN"; return true; }
  return false;
}

/** Delete one object, then PROVE it is gone on a fresh request — a delete that
 *  answered 200 but left the object is the failure a count cannot see. */
async function deleteR2Object(key) {
  const res = await fetch(r2ObjectUrl(R2_ACCOUNT, R2_BUCKET, key), {
    method: "DELETE",
    headers: { Authorization: `Bearer ${R2_TOKEN}` },
  });
  if (!res.ok && res.status !== 404) {
    return { ok: false, why: `DELETE answered HTTP ${res.status}${res.status === 403 ? " (token lacks R2 Object DELETE on this bucket?)" : ""}` };
  }
  const state = await verifyKeyAbsent({ accountId: R2_ACCOUNT, bucket: R2_BUCKET, token: R2_TOKEN, key });
  return state === "absent" ? { ok: true } : { ok: false, why: `still ${state} after delete` };
}

async function purgeR2(paths) {
  if (!paths.length) { note("R2: no objects to delete."); return; }
  if (!resolveR2Token()) {
    die("R2: no Cloudflare token with R2 Object DELETE found (R2_API_TOKEN / " +
        `${R2_TOKEN_FILE} / CLOUDFLARE_API_TOKEN). Provide one, or pass R2_SKIP=1 to do the DB deletes only ` +
        "(after an R2_ONLY run has removed the objects). Nothing was deleted.", 2);
  }
  note(`R2: deleting ${paths.length} object(s) from bucket ${R2_BUCKET} using ${R2_TOKEN_SOURCE}.`);
  let gone = 0;
  const failed = [];
  for (const key of paths) {
    const r = await deleteR2Object(key);
    if (r.ok) gone++;
    else failed.push({ key, why: r.why });
  }
  for (const f of failed) bad(`  R2 FAILED ${f.key}: ${f.why}`);
  note(`R2: ${gone} of ${paths.length} object(s) now absent; ${failed.length} failed.`);
  if (failed.length) die(`R2 deletion incomplete — the database was NOT touched. Fix the token and re-run.`, 1);
}

function writeKeysFile(paths) {
  if (!R2_KEYS_OUT) return;
  mkdirSync(dirname(R2_KEYS_OUT), { recursive: true });
  writeFileSync(R2_KEYS_OUT, `${paths.join("\n")}\n`, "utf8");
  note(`R2 keys written to ${R2_KEYS_OUT} (${paths.length} line(s)) for a separate R2 cleanup.`);
}

/* ── the fresh-connection check: re-read the VALUES, not a receipt ─────────── */
async function verifyPurgedShape(client, companyId, mailboxAddress, addressId) {
  const [addr] = await client.unsafe(
    `SELECT id, active FROM public.email_addresses WHERE id = $1`, [addressId]);
  const params = purgeParams({ companyId, mailboxAddress, addressId });
  const [left] = await client.unsafe(censusSql, params);
  const counts = {
    addressRowPresent: Array.isArray([addr]) && addr !== undefined,
    threads: Number(left.threads), messages: Number(left.messages),
    attachments: Number(left.attachments), thread_reads: Number(left.thread_reads),
    message_acks: Number(left.message_acks), replying: Number(left.replying),
    aliases: Number(left.aliases), grants: Number(left.grants),
  };
  const problems = [];
  if (counts.addressRowPresent) problems.push("the mailbox address row is still present");
  for (const [k, v] of Object.entries(counts)) {
    if (k !== "addressRowPresent" && v !== 0) problems.push(`${v} ${k} row(s) remain`);
  }
  return { counts, problems };
}

async function resolveMailbox(client) {
  const rows = await client.unsafe(
    `SELECT id, address, company_id, active FROM public.email_addresses WHERE id = $1`, [ADDRESS_ID]);
  return rows[0] ?? null;
}

async function loadPaths(client, companyId, mailboxAddress) {
  const rows = await client.unsafe(captureStoragePathsSql, [companyId, mailboxAddress]);
  const paths = rows.map((r) => r.storage_path).filter(Boolean);
  const unique = [...new Set(paths)];
  const shared = await client.unsafe(sharedPathsSql, [companyId, mailboxAddress, unique]);
  const sharedSet = new Set(shared.map((r) => r.storage_path));
  const safe = unique.filter((p) => !sharedSet.has(p));
  return { safe, shared: [...sharedSet] };
}

async function main() {
  /* ── R2-only, from a key file: no database at all ─────────────────────── */
  if (R2_ONLY && R2_KEYS_IN) {
    const keys = readFileSync(R2_KEYS_IN, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    note(`R2_ONLY from ${R2_KEYS_IN}: ${keys.length} key(s).`);
    await purgeR2([...new Set(keys)]);
    note("R2_ONLY done. The database was not touched.");
    return;
  }

  if (!DSN) die("need DATABASE_URL", 2);
  if (!ADDRESS_ID) die("need ADDRESS_ID (public.email_addresses.id of the mailbox)", 2);

  const sql = postgres(DSN, { ssl: "require", prepare: false, max: 1 });
  try {
    const box = await resolveMailbox(sql);
    if (!box) {
      note(`No email_addresses row for ADDRESS_ID ${ADDRESS_ID} — already purged, or never existed. Nothing to do.`);
      return;
    }
    const companyId = Number(box.company_id);
    const mailboxAddress = String(box.address);
    note(`Mailbox ${maskAddress(mailboxAddress)} (id ${box.id}), company ${companyId}, active=${box.active}.`);

    const params = purgeParams({ companyId, mailboxAddress, addressId: box.id });
    const [census] = await sql.unsafe(censusSql, params);
    const { safe, shared } = await loadPaths(sql, companyId, mailboxAddress);

    note("");
    note("=== WHAT THIS MAILBOX HOLDS IN THE ERP ===");
    note(`  threads:            ${census.threads}`);
    note(`  messages:           ${census.messages}`);
    note(`  attachments:        ${census.attachments}  (R2 objects to delete: ${safe.length}${shared.length ? `, ${shared.length} SHARED and kept` : ""})`);
    note(`  per-thread reads:   ${census.thread_reads}`);
    note(`  message acks:       ${census.message_acks}`);
    note(`  "replying" rows:    ${census.replying}`);
    note(`  access grants:      ${census.grants}`);
    note(`  read-time aliases:  ${census.aliases}`);
    note(`  address row:        1`);
    for (const s of shared) bad(`  SHARED object kept (referenced outside this mailbox): ${s}`);

    /* ── R2-only, live from the DB ──────────────────────────────────────── */
    if (R2_ONLY) {
      note("");
      writeKeysFile(safe);
      if (!APPLY) { note("R2_ONLY is a destructive mode — pass MODE=apply to delete. Nothing deleted."); return; }
      if (process.env.CONFIRM !== CONFIRM_PHRASE) die(`R2_ONLY apply requires CONFIRM="${CONFIRM_PHRASE}".`);
      await purgeR2(safe);
      note("R2_ONLY done. The database was not touched; run MODE=apply R2_SKIP=1 to remove the DB rows.");
      return;
    }

    if (!APPLY) {
      note("");
      note(`PLAN ONLY — nothing deleted. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
      writeKeysFile(safe);
      return;
    }

    /* ── APPLY ──────────────────────────────────────────────────────────── */
    if (Number(box.active) !== 0 && !ALLOW_ACTIVE) {
      die("The mailbox is still ACTIVE. Turn it off in the ERP first (Team -> Mailboxes -> Active off), " +
          "or pass ALLOW_ACTIVE=1. Nothing was deleted.", 2);
    }

    writeKeysFile(safe);

    if (R2_SKIP) {
      note("");
      note(`R2_SKIP=1 — leaving ${safe.length} R2 object(s) UNTOUCHED. They must already be gone (an R2_ONLY run ` +
           "before this), or be deleted afterwards from the R2_KEYS_OUT file. The DB rows are removed now.");
    } else {
      note("");
      await purgeR2(safe);
    }

    note("");
    note("=== DELETING DB ROWS (one transaction, child-before-parent) ===");
    const deleted = {};
    await sql.begin(async (tx) => {
      for (const step of deletePlan({ companyId, mailboxAddress, addressId: box.id })) {
        const res = await tx.unsafe(step.text, step.params);
        deleted[step.table] = res.count ?? 0;
        note(`  ${String(deleted[step.table]).padStart(4)}  ${step.table} — ${step.label}`);
      }
    });
  } finally {
    await sql.end({ timeout: 5 });
  }

  /* Re-read on a SECOND, fresh connection — the session that wrote is the worst
     witness that the write landed. */
  const check = postgres(DSN, { ssl: "require", prepare: false, max: 1 });
  try {
    const box = await check.unsafe(
      `SELECT address, company_id FROM public.email_addresses WHERE id = $1`, [ADDRESS_ID]);
    if (box.length === 0) {
      note("");
      note("=== VERIFIED ON A FRESH CONNECTION ===");
      note("  The mailbox address row is gone; re-reading its threads/messages/attachments by id yields none.");
      note("  Purge complete.");
      return;
    }
    const mailboxAddress = String(box[0].address);
    const companyId = Number(box[0].company_id);
    const { problems, counts } = await verifyPurgedShape(check, companyId, mailboxAddress, ADDRESS_ID);
    note("");
    note("=== VERIFIED ON A FRESH CONNECTION ===");
    note(`  remaining: ${JSON.stringify(counts)}`);
    if (problems.length) {
      for (const p of problems) bad(`  STILL PRESENT: ${p}`);
      die("Purge did NOT fully complete — see above.", 1);
    }
    note("  Purge complete.");
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch(async (e) => {
  bad(e.message);
  process.exit(1);
});
