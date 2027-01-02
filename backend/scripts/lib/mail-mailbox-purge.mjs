// ---------------------------------------------------------------------------
// mail-mailbox-purge.mjs — the one source of truth for WHAT a mailbox purge
// deletes and in WHICH order, so the I/O script and its test read the same list.
//
// NO SHEBANG, ON PURPOSE. backend/tests/mailMailboxPurge.test.mjs imports this,
// and a `#!` in an imported .mjs is a load-time SyntaxError on Windows vitest
// (CLAUDE.md, "Modules imported by tests live in backend/scripts/lib/").
//
// Everything here is PURE: inputs in, SQL text / URLs / strings out. No
// filesystem, no database, no network, no process.exit. The caller does the I/O.
//
// THE MAIL-CENTER TABLES HAVE NO FOREIGN KEYS (migration 0039 declares indexes
// only), so nothing cascades: every child row has to be deleted by hand, and in
// child-before-parent order, or a delete leaves rows that nothing can ever reach
// again. The ONE exception is email_address_aliases, whose address_id carries
// `ON DELETE CASCADE` to email_addresses (migration 20261218T1000) — it is still
// listed explicitly below so the plan is complete on its face and a re-read can
// assert it gone rather than assume the cascade fired.
// ---------------------------------------------------------------------------

/** Typed on purpose, not CONFIRM=1 (the release-discipline gate wants >= 8). */
export const CONFIRM_PHRASE = "PURGE THIS MAILBOX FOR GOOD";

/** The R2 object-store defaults the ERP uses (POD_BUCKET -> bucket houzs-erp on
 *  the company account), matching upload-line-photos-r2.mjs / the photo index. */
export const R2_ACCOUNT_DEFAULT = "816e457307d7fa0491c2a08a72ad5dcd";
export const R2_BUCKET_DEFAULT = "houzs-erp";
const CF_API = "https://api.cloudflare.com/client/v4";

/**
 * Mask an address for a log line. This repository is PUBLIC and its Actions logs
 * are public, so a mailbox address must never be printed whole: keep only the
 * first character of the local part and the shape, drop everything else.
 *   hr@houzscentury.com -> h***@***
 */
export function maskAddress(addr) {
  const s = String(addr ?? "").trim();
  const at = s.indexOf("@");
  if (at <= 0) return s ? "***" : "(none)";
  return `${s.slice(0, 1)}***@***`;
}

/**
 * The two scoping sub-selects every delete hangs off, both bound to the active
 * company and the exact mailbox address. Exported so the count query and the
 * delete steps cannot drift from one another.
 *
 * Placeholders: $1 = company_id (int), $2 = mailbox address (text),
 * $3 = email_addresses.id (text).
 */
export const THREAD_SELECT =
  "SELECT id FROM public.email_threads WHERE company_id = $1 AND lower(mailbox_address) = lower($2)";
export const MESSAGE_SELECT = `SELECT id FROM public.email_messages WHERE thread_id IN (${THREAD_SELECT})`;

/**
 * The ordered delete plan — children first, parents last. Each step is a whole,
 * self-scoped statement carrying its OWN params, numbered $1.. with no gaps:
 * run any one of them alone and it still only touches this company's rows for
 * this one mailbox, because the scope lives in the statement, never in the order.
 *
 * Per-step params, not one shared array, ON PURPOSE. Postgres' extended protocol
 * cannot infer the type of a parameter the statement never references, so a
 * mailbox-scoped DELETE handed a trailing address-id it does not use fails with
 * "could not determine data type of parameter $N". Each step is given exactly
 * the values its own placeholders name.
 *
 * @returns {Array<{ table: string, label: string, text: string, params: unknown[] }>}
 */
export function deletePlan({ companyId, mailboxAddress, addressId }) {
  const box = [companyId, mailboxAddress]; // $1 company_id, $2 mailbox address
  return [
    {
      table: "email_message_acks",
      label: "acknowledgement rows (one per staff recipient owed an ack)",
      text: `DELETE FROM public.email_message_acks WHERE message_id IN (${MESSAGE_SELECT})`,
      params: box,
    },
    {
      table: "email_attachments",
      label: "attachment index rows (the R2 objects are deleted separately — see captureStoragePathsSql)",
      text: `DELETE FROM public.email_attachments WHERE message_id IN (${MESSAGE_SELECT})`,
      params: box,
    },
    {
      table: "email_thread_reads",
      label: "per-person read marks",
      text: `DELETE FROM public.email_thread_reads WHERE thread_id IN (${THREAD_SELECT})`,
      params: box,
    },
    {
      table: "mail_thread_replying",
      label: "short-lived \"is writing a reply\" rows",
      text: `DELETE FROM public.mail_thread_replying WHERE thread_id IN (${THREAD_SELECT})`,
      params: box,
    },
    {
      table: "email_messages",
      label: "the messages themselves",
      text: `DELETE FROM public.email_messages WHERE company_id = $1 AND thread_id IN (${THREAD_SELECT})`,
      params: box,
    },
    {
      table: "email_threads",
      label: "the conversations",
      text: THREAD_SELECT.replace(/^SELECT id FROM/, "DELETE FROM"),
      params: box,
    },
    {
      table: "email_address_aliases",
      label: "read-time aliases of this address (also ON DELETE CASCADE)",
      text: "DELETE FROM public.email_address_aliases WHERE address_id = $1",
      params: [addressId],
    },
    {
      table: "email_address_access",
      label: "shared-mailbox access grants",
      text: "DELETE FROM public.email_address_access WHERE address_id = $1",
      params: [addressId],
    },
    {
      table: "email_addresses",
      label: "the mailbox address row itself",
      text: "DELETE FROM public.email_addresses WHERE id = $1 AND company_id = $2",
      params: [addressId, companyId],
    },
  ];
}

/** The three bind values the census / shape re-read take, in order. */
export function purgeParams({ companyId, mailboxAddress, addressId }) {
  return [companyId, mailboxAddress, addressId];
}

/** Read the R2 storage paths BEFORE the attachment rows are deleted — once they
 *  are gone, nothing names the objects any more. NULL paths are excluded so the
 *  caller never tries to delete an empty key. */
export const captureStoragePathsSql = `SELECT storage_path FROM public.email_attachments
  WHERE storage_path IS NOT NULL AND message_id IN (${MESSAGE_SELECT})`;

/**
 * One read-only census of everything the purge will remove, as a single row of
 * named counts. Shares THREAD_SELECT / MESSAGE_SELECT so the preview and the
 * deletes can never describe different sets.
 */
export const censusSql = `
  SELECT
    (SELECT count(*) FROM public.email_threads WHERE company_id = $1 AND lower(mailbox_address) = lower($2)) AS threads,
    (SELECT count(*) FROM public.email_messages WHERE thread_id IN (${THREAD_SELECT})) AS messages,
    (SELECT count(*) FROM public.email_attachments WHERE message_id IN (${MESSAGE_SELECT})) AS attachments,
    (SELECT count(DISTINCT storage_path) FROM public.email_attachments
       WHERE storage_path IS NOT NULL AND message_id IN (${MESSAGE_SELECT})) AS r2_objects,
    (SELECT count(*) FROM public.email_thread_reads WHERE thread_id IN (${THREAD_SELECT})) AS thread_reads,
    (SELECT count(*) FROM public.email_message_acks WHERE message_id IN (${MESSAGE_SELECT})) AS message_acks,
    (SELECT count(*) FROM public.mail_thread_replying WHERE thread_id IN (${THREAD_SELECT})) AS replying,
    (SELECT count(*) FROM public.email_address_aliases WHERE address_id = $3) AS aliases,
    (SELECT count(*) FROM public.email_address_access WHERE address_id = $3) AS grants`;

/** Would any object at one of these paths still be referenced by a NON-mailbox
 *  attachment row? If so the object is shared and must NOT be deleted from R2.
 *  Binds [$1 company_id, $2 mailbox address, $3 storage paths] — the mailbox's
 *  own rows (MESSAGE_SELECT) are excluded, so any hit is a genuine outside use. */
export const sharedPathsSql = `SELECT DISTINCT a.storage_path FROM public.email_attachments a
  WHERE a.storage_path = ANY($3::text[])
    AND a.message_id NOT IN (${MESSAGE_SELECT})`;

/** Cloudflare REST URL for one R2 object (GET to probe, DELETE to remove). */
export function r2ObjectUrl(account, bucket, key) {
  return `${CF_API}/accounts/${account}/r2/buckets/${bucket}/objects/${encodeURIComponent(key)}`;
}
