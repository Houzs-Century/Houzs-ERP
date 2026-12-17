export interface SkippedAttachment {
  filename: string;
  sizeBytes: number;
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The line shown on a message when the mail sync left files in Gmail for being too large, or null when it left none. */
export function skippedAttachmentNote(skipped: SkippedAttachment[] | null | undefined): string | null {
  const list = (skipped ?? []).filter((s) => s && s.filename);
  if (list.length === 0) return null;
  const names = list.map((s) => (s.sizeBytes > 0 ? `${s.filename} (${megabytes(s.sizeBytes)})` : s.filename)).join(", ");
  return list.length === 1
    ? `1 attachment was too large to import: ${names}. Open this email in Gmail to get it.`
    : `${list.length} attachments were too large to import: ${names}. Open this email in Gmail to get them.`;
}
