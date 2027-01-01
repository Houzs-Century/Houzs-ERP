// ---------------------------------------------------------------------------
// houzs-mail-sync — Gmail (Google Workspace) IMAP -> ERP inbound bridge
// ---------------------------------------------------------------------------
// The company mailbox lives on Google Workspace (Gmail). This script polls it
// over IMAP (READ-ONLY — it never alters \Seen, so the humans' unread counts
// are untouched) and POSTs every message to the ERP's secret-guarded endpoint
// POST /api/mail-center/inbound. That endpoint dedups by Message-ID, so
// re-fetching a recent window (or re-running a backfill) NEVER double-inserts.
//
// It is NOT part of the Cloudflare Worker bundle — it runs on a GitHub Actions
// cron (see ../.github/workflows/mail-sync.yml). The payload it POSTs is the
// ERP's InboundEmailPayload (see backend/src/routes/mail-center.ts); the same
// shape the standalone CF Email Worker would send, so receive works whichever
// path is active — with NO MX change required.
//
// FREE-ALIAS MODEL (current): the five department mailboxes — operation@ /
// sales@ / marketing@ / finance@ / hr@houzscentury.com — are ALIASES of the
// single hello@ Google Workspace user in Google Admin, NOT separate accounts.
// So ALL department mail lands in hello@'s ONE inbox. We pull that single mailbox
// (IMAP_USER / IMAP_PASSWORD) and forward each message's Delivered-To / To
// headers; the ERP routes the message to the right department mailbox by matching
// Delivered-To (the alias the sender used) against its registered email_addresses
// — see toPayload + the ERP's ingestInboundEmail. A single hello@ pull is enough.
//
// MULTI-ACCOUNT (back-compat, optional): if the company ever splits the dept
// mailboxes back into SEPARATE Google accounts, set IMAP_ACCOUNTS (a JSON array
// of {user,password}); this job will iterate and pull each in turn. The ERP
// dedups by Message-ID so a cross-posted message is stored once. Dept routing no
// longer DEPENDS on per-account pulls — it is driven by Delivered-To — so this
// path is purely a convenience for a future split, not a requirement.
//
// Required env (GitHub Actions secrets — see README.md):
//   IMAP_USER            the shared Gmail address, hello@houzscentury.com
//   IMAP_PASSWORD        that account's Google App Password (NOT the login pw)
//   MAIL_INBOUND_SECRET  shared secret; MUST equal the ERP's MAIL_INBOUND_SECRET (>= 16 chars)
//   MAIL_INBOUND_URL     the ERP worker, e.g.
//                        https://autocount-sync-api.houzs-erp.workers.dev/api/mail-center/inbound
//
// Optional extra accounts (MERGED with the IMAP_USER/IMAP_PASSWORD pair):
//   IMAP_ACCOUNTS        JSON array of accounts, e.g.
//                          [{"user":"hello@houzscentury.com","password":"app-pw"},
//                           {"user":"sales@houzscentury.com","password":"app-pw"}]
//                        Each `password` is that account's Google App Password.
//
// Optional env (sensible defaults), applied to EVERY account:
//   IMAP_HOST / IMAP_PORT  default imap.gmail.com / 993
//   IMAP_MAILBOX           IMAP folder to read (default INBOX)
//   IMAP_EXTRA_FOLDERS     comma-separated Gmail labels also read when the
//                          account has them (default ERP), so a Gmail filter can
//                          move ERP-only mail out of the inbox without the ERP
//                          missing it. A label the account lacks is skipped.
//   BACKFILL               "true"/"1" => fetch ALL history once; else incremental
//   SINCE_DAYS             incremental look-back window in days (default 3)
// ---------------------------------------------------------------------------

import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { maskAddress, redactAddresses, attachmentLabel } from "./log-safe.mjs";
import {
  addrList,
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

const MAIL_INBOUND_URL =
  (process.env.MAIL_INBOUND_URL || "").trim() ||
  "https://autocount-sync-api.houzs-erp.workers.dev/api/mail-center/inbound";
const SECRET = (process.env.MAIL_INBOUND_SECRET || "").trim();
const IMAP_HOST = (process.env.IMAP_HOST || "").trim() || "imap.gmail.com";
const IMAP_PORT = Number(process.env.IMAP_PORT || 993) || 993;
const IMAP_MAILBOX = (process.env.IMAP_MAILBOX || "").trim() || "INBOX";
const IMAP_EXTRA_FOLDERS = parseFolderList(process.env.IMAP_EXTRA_FOLDERS ?? "ERP");
const BACKFILL = /^(1|true|yes)$/i.test(process.env.BACKFILL || "");
const SINCE_DAYS = Number(process.env.SINCE_DAYS || 3) || 3;
const MAX_CATCH_UP_DAYS = 60;
const KNOWN_BATCH = 200;
const ATTEMPTS_PER_MAILBOX = 2;

// Resolve the account list. DEFAULT path is the single shared hello@ mailbox
// (IMAP_USER / IMAP_PASSWORD) — enough for the free-alias model. The optional
// IMAP_ACCOUNTS (JSON [{user,password}, …]) ADDS further accounts (e.g. another
// company's hello@2990shome.com); the two sources MERGE, de-duplicated by
// lowercased user. Returns a normalised list of {user,password}.
function resolveAccounts() {
  const raw = (process.env.IMAP_ACCOUNTS || "").trim();
  let list = [];
  if (raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      console.error(
        "FATAL: IMAP_ACCOUNTS is not valid JSON. Expected an array like " +
          '[{"user":"hello@houzscentury.com","password":"app-pw"}].',
      );
      process.exit(1);
    }
    if (!Array.isArray(parsed)) {
      console.error("FATAL: IMAP_ACCOUNTS must be a JSON ARRAY of {user,password} objects.");
      process.exit(1);
    }
    list = parsed.map((a) => ({
      user: String((a && (a.user ?? a.email)) || "").trim(),
      password: String((a && (a.password ?? a.pass)) || ""),
    }));
  }

  // MERGE the legacy single-account pair (IMAP_USER / IMAP_PASSWORD) rather
  // than letting IMAP_ACCOUNTS override it: adding another company's mailbox
  // (hello@2990shome.com) then needs ONE new secret, not re-entering the
  // existing hello@houzscentury.com app password into IMAP_ACCOUNTS. A blank
  // pair is dropped by the empties filter below; a double listing is de-duped.
  list.push({
    user: (process.env.IMAP_USER || "").trim(),
    password: process.env.IMAP_PASSWORD || "",
  });

  // Drop empties + de-dup by lowercased user (a repeated address is harmless via
  // Message-ID dedup, but skipping it saves a needless IMAP login).
  const seen = new Set();
  const out = [];
  for (const a of list) {
    if (!a.user || !a.password) continue;
    const key = a.user.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

if (SECRET.length < 16) {
  console.error(
    "FATAL: MAIL_INBOUND_SECRET is unset or < 16 chars. Set it as a GitHub secret AND on the ERP worker (Cloudflare) — the two MUST match.",
  );
  process.exit(1);
}

const ACCOUNTS = resolveAccounts();
if (ACCOUNTS.length === 0) {
  console.error(
    "FATAL: no mailbox accounts configured. Set IMAP_ACCOUNTS (JSON [{user,password}, …]) " +
      "or the single IMAP_USER + IMAP_PASSWORD (each password is a Google App Password).",
  );
  process.exit(1);
}

function firstAddress(field) {
  const list = addrList(field);
  return list.length ? list[0] : "";
}

function firstName(field) {
  if (!field) return undefined;
  const value = Array.isArray(field) ? field : field.value;
  if (Array.isArray(value) && value[0] && value[0].name) {
    const n = String(value[0].name).trim();
    return n || undefined;
  }
  return undefined;
}

const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 15 * 1024 * 1024;

async function postToErp(payload) {
  const res = await fetch(MAIL_INBOUND_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-mail-secret": SECRET },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `ERP POST ${res.status} ${res.statusText} ${detail}`.trim(),
    );
  }
  return res.json().catch(() => ({}));
}

/** Calls one of the ERP's sync helper endpoints. Returns null when the ERP cannot answer, so the pull carries on without it. */
async function erpControl(path, body) {
  try {
    const res = await fetch(`${MAIL_INBOUND_URL.replace(/\/+$/, "")}/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-mail-secret": SECRET },
      body: JSON.stringify(body),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function knownMessageIds(heads) {
  const known = new Set();
  const withId = heads.filter((h) => h.messageId);
  for (let i = 0; i < withId.length; i += KNOWN_BATCH) {
    const items = withId.slice(i, i + KNOWN_BATCH).map((h) => ({ messageId: h.messageId, recipients: h.recipients }));
    const r = await erpControl("known", { items });
    for (const id of (r && Array.isArray(r.known) ? r.known : [])) known.add(id);
  }
  return known;
}

function toPayload(parsed, sourceMailbox) {
  const from = firstAddress(parsed.from);
  const fromName = firstName(parsed.from);
  const { to, cc, deliveredTo } = recipientsOf(parsed, sourceMailbox);
  let references;
  if (Array.isArray(parsed.references)) {
    references = parsed.references.map((s) => String(s).trim()).filter(Boolean);
  } else if (typeof parsed.references === "string") {
    references = parsed.references
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const date =
    parsed.date instanceof Date
      ? parsed.date.toISOString()
      : parsed.date || undefined;
  const { send, skipped } = splitAttachments(parsed.attachments, MAX_ATTACHMENT_BYTES, MAX_TOTAL_ATTACHMENT_BYTES);
  for (const s of skipped) {
    console.warn(`  SKIP attachment (${attachmentLabel(s.filename)}) — ${s.sizeBytes} bytes is over the cap`);
  }
  return {
    from,
    fromName,
    to: to.length ? to : deliveredTo,
    deliveredTo: deliveredTo.length ? deliveredTo : undefined,
    cc: cc.length ? cc : undefined,
    subject: parsed.subject || undefined,
    text: parsed.text || undefined,
    html: parsed.html || undefined,
    messageId: parsed.messageId || undefined,
    inReplyTo: parsed.inReplyTo || undefined,
    references: references && references.length ? references : undefined,
    date,
    attachments: send.length ? send : undefined,
    skippedAttachments: skipped.length ? skipped : undefined,
  };
}

async function syncFolder(client, folder, imapUser, query, seenIds, retryKeys) {
  const counts = { total: 0, added: 0, deduped: 0, failed: 0, failedKeys: [], reached: [] };
  const lock = await client.getMailboxLock(folder, { readOnly: true });
  try {
    const version = String(client.mailbox.uidValidity);
    const again = retryUids(retryKeys, folder, version);
    const found = (await client.search(query, { uid: true })) || [];
    const still = again.length ? (await client.search({ uid: again.join(",") }, { uid: true })) || [] : [];
    const uids = [...new Set([...found, ...still])];
    counts.reached = uids.map((uid) => failedKey(folder, version, uid));
    const fail = (uid) => {
      counts.failed++;
      counts.failedKeys.push(failedKey(folder, version, uid));
    };
    const all = [];
    if (uids.length) {
      for await (const msg of client.fetch(uids, { uid: true, headers: true }, { uid: true })) {
        const parsed = msg.headers ? await simpleParser(msg.headers) : {};
        all.push({
          uid: msg.uid,
          messageId: parsed.messageId || "",
          recipients: recipientsOf(parsed, imapUser).all,
        });
      }
    }
    const heads = notYetSeen(all, seenIds);
    counts.total = heads.length;
    const todo = uidsToDownload(heads, await knownMessageIds(heads));
    counts.deduped = counts.total - todo.length;
    if (todo.length) {
      for await (const msg of client.fetch(todo, { source: true }, { uid: true })) {
        try {
          if (!msg.source) {
            fail(msg.uid);
            continue;
          }
          const parsed = await simpleParser(msg.source);
          const payload = toPayload(parsed, imapUser);
          if (!payload.from) {
            fail(msg.uid);
            continue;
          }
          const r = await postToErp(payload);
          if (r && r.deduped) counts.deduped++;
          else counts.added++;
        } catch (e) {
          fail(msg.uid);
          console.error(`  msg fail:`, redactAddresses((e && e.message) || e));
        }
      }
    }
  } finally {
    lock.release();
  }
  return counts;
}

async function syncMailbox(account) {
  const { user: imapUser, password: imapPassword } = account;
  const state = BACKFILL ? null : await erpControl("sync-state", { account: imapUser });
  const sinceDays = sinceDaysFor(state && state.lastSuccessAt, new Date(), SINCE_DAYS, MAX_CATCH_UP_DAYS);
  const client = new ImapFlow({
    host: IMAP_HOST,
    port: IMAP_PORT,
    secure: true,
    auth: { user: imapUser, pass: imapPassword },
    logger: false,
  });
  const retryKeys = state && Array.isArray(state.retry) ? state.retry : [];
  const sum = { total: 0, added: 0, deduped: 0, failed: 0, failedKeys: [] };
  const reached = new Set();
  let folders = [IMAP_MAILBOX];
  await client.connect();
  try {
    if (IMAP_EXTRA_FOLDERS.length) {
      const listed = await client.list();
      folders = foldersToRead(IMAP_MAILBOX, IMAP_EXTRA_FOLDERS, listed.map((f) => f.path));
    }
    const query = BACKFILL ? { all: true } : { since: new Date(Date.now() - sinceDays * 86_400_000) };
    const seenIds = new Set();
    for (const folder of folders) {
      const c = await syncFolder(client, folder, imapUser, query, seenIds, retryKeys);
      sum.failedKeys.push(...c.failedKeys);
      for (const key of c.reached) reached.add(key);
      sum.total += c.total;
      sum.added += c.added;
      sum.deduped += c.deduped;
      sum.failed += c.failed;
    }
  } finally {
    await client.logout().catch(() => {});
  }
  console.log(
    `${maskAddress(imapUser)}: ${sum.total} seen, ${sum.added} new, ${sum.deduped} already stored, ${sum.failed} failed (window ${BACKFILL ? "all" : `${sinceDays}d`}, ${folders.length} folder${folders.length === 1 ? "" : "s"})`,
  );
  return stillFailed(sum.failedKeys, retryKeys, reached);
}

let anyHardFail = false;
console.log(
  `Syncing ${ACCOUNTS.length} mailbox${ACCOUNTS.length === 1 ? "" : "es"}: ${ACCOUNTS.map((a) => maskAddress(a.user)).join(", ")}`,
);
for (const account of ACCOUNTS) {
  let lastError = null;
  let failed = null;
  for (let attempt = 1; attempt <= ATTEMPTS_PER_MAILBOX; attempt++) {
    try {
      failed = await syncMailbox(account);
      lastError = null;
      break;
    } catch (e) {
      lastError = redactAddresses((e && e.message) || e);
      console.error(`MAILBOX ${maskAddress(account.user)} FAILED (attempt ${attempt} of ${ATTEMPTS_PER_MAILBOX}):`, lastError);
    }
  }
  if (lastError) anyHardFail = true;
  await erpControl("sync-report", { account: account.user, ok: !lastError, error: lastError, failed });
}
console.log(
  `Done. mode=${BACKFILL ? "BACKFILL(all)" : `incremental(${SINCE_DAYS}d)`} -> ${MAIL_INBOUND_URL}`,
);
process.exit(anyHardFail ? 1 : 0);
