import { deliveredToList } from "./envelope.mjs";

/** Flattens a mailparser address field (from / to / cc) to bare addresses. */
export function addrList(field) {
  if (!field) return [];
  const value = Array.isArray(field) ? field : field.value;
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const a of value) {
    if (a && a.address) out.push(String(a.address).trim());
    if (a && a.group) out.push(...addrList({ value: a.group }));
  }
  return out.filter(Boolean);
}

/** The recipients the ERP routes on, from full mail or from its headers alone: envelope first, then To, then Cc. */
export function recipientsOf(parsed, sourceMailbox) {
  const to = addrList(parsed.to);
  const cc = addrList(parsed.cc);
  let deliveredTo = deliveredToList(parsed);
  if (deliveredTo.length === 0 && sourceMailbox) deliveredTo = [sourceMailbox];
  return { to, cc, deliveredTo, all: [...deliveredTo, ...to, ...cc] };
}

/** How many days back to search: the usual window, widened to cover the time since the last finished pull. */
export function sinceDaysFor(lastSuccessAt, now, baseDays, capDays) {
  const last = Date.parse(lastSuccessAt || "");
  if (!Number.isFinite(last)) return baseDays;
  const gapDays = Math.ceil((now.getTime() - last) / 86_400_000) + 1;
  return Math.min(capDays, Math.max(baseDays, gapDays));
}

/** UIDs whose full source still has to be downloaded: no Message-ID, or one the ERP does not have. */
export function uidsToDownload(heads, known) {
  return heads.filter((h) => !h.messageId || !known.has(h.messageId)).map((h) => h.uid);
}

/** Splits attachments into the ones sent to the ERP and the ones left in Gmail for being over a cap. */
export function splitAttachments(list, maxEach, maxTotal) {
  const send = [];
  const skipped = [];
  let total = 0;
  for (const att of Array.isArray(list) ? list : []) {
    const buf = att && att.content;
    if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) continue;
    const filename = (att && att.filename) || "attachment";
    if (buf.length > maxEach || total + buf.length > maxTotal) {
      skipped.push({ filename, sizeBytes: buf.length });
      continue;
    }
    total += buf.length;
    send.push({
      filename,
      contentType: (att && att.contentType) || "application/octet-stream",
      contentId: (att && att.contentId) || undefined,
      contentBase64: buf.toString("base64"),
    });
  }
  return { send, skipped };
}

/** Folder names from a comma-separated setting, blanks dropped. */
export function parseFolderList(raw) {
  return String(raw ?? "")
    .split(",")
    .map((f) => f.trim())
    .filter(Boolean);
}

/** The primary folder, then each extra folder the account actually has (matched case-insensitively, server spelling kept), each once. */
export function foldersToRead(primary, extras, listedPaths) {
  const byLower = new Map(listedPaths.map((p) => [String(p).toLowerCase(), String(p)]));
  const out = [primary];
  const seen = new Set([primary.toLowerCase()]);
  for (const want of extras) {
    const key = want.toLowerCase();
    const real = byLower.get(key);
    if (!real || seen.has(key)) continue;
    seen.add(key);
    out.push(real);
  }
  return out;
}

/** Headers not already taken from an earlier folder in this run; a header with no Message-ID is always kept. */
export function notYetSeen(heads, seenIds) {
  const keep = [];
  for (const h of heads) {
    if (h.messageId && seenIds.has(h.messageId)) continue;
    if (h.messageId) seenIds.add(h.messageId);
    keep.push(h);
  }
  return keep;
}

/** The name of one mail for the retry list: its folder, the folder's version, and its number there. No address, no subject. */
export function failedKey(folder, version, uid) {
  return `${folder}|${version}|${uid}`;
}

/** What is still not saved: the mails that failed now, and the earlier ones this pull could not find again (moved, deleted,
 *  or renumbered by Gmail). Those stay on the list for a person. */
export function stillFailed(failedNow, retryKeys, reached) {
  return [...new Set([...retryKeys.filter((k) => !reached.has(k)), ...failedNow])];
}

/** Numbers to fetch again in this folder, however old the mail is. A folder Gmail has renumbered gives none. */
export function retryUids(keys, folder, version) {
  const prefix = `${folder}|${version}|`;
  return keys
    .filter((k) => typeof k === "string" && k.startsWith(prefix))
    .map((k) => Number(k.slice(prefix.length)))
    .filter((n) => Number.isInteger(n) && n > 0);
}
