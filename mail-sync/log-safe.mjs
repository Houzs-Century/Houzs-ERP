const ADDRESS_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** Mailbox label for the run log: first letter of the local part and of the domain only. */
export function maskAddress(address) {
  const s = String(address || "").trim();
  const at = s.lastIndexOf("@");
  if (at <= 0 || at === s.length - 1) return "(mailbox)";
  return `${s[0]}***@${s[at + 1]}***`;
}

/** Free text (an error message, an ERP response) with every address in it masked. */
export function redactAddresses(text) {
  return String(text ?? "").replace(ADDRESS_RE, (a) => maskAddress(a));
}

/** Attachment label for the run log: the extension only, never the file name. */
export function attachmentLabel(filename) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(filename || "").trim());
  return m ? `.${m[1].toLowerCase()} file` : "file";
}
