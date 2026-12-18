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
