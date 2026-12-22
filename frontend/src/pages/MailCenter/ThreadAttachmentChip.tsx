import { useEffect, useState } from "react";
import { Paperclip } from "lucide-react";
import { api } from "../../api/client";
import { useToast } from "../../hooks/useToast";
import { cn } from "../../lib/utils";
import { openLoadedTab } from "../../lib/openLoadedTab";

/** A file on a message in a mail thread, as the thread detail returns it. */
export type MailAttachment = {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  contentId?: string;
};

/** "12 KB", "1.4 MB"; empty for an unknown size. */
export function formatBytes(bytes: number): string {
  if (!bytes || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
}

/** Whether the file is a picture, shown as an 80 px thumbnail in the thread. */
export function isImageAttachment(a: MailAttachment): boolean {
  return /^image\//i.test(a.contentType || "");
}

const attachmentPath = (att: MailAttachment) => `/api/mail-center/attachments/${att.id}`;

/**
 * One attachment in a thread. A picture is fetched as the thread opens, for its
 * thumbnail; any other file (PDF, spreadsheet, zip) is fetched only when it is
 * clicked, then opened in a new tab (audit 2026-12-17: every file used to be
 * downloaded in full the moment a thread opened).
 */
export function ThreadAttachmentChip({ att }: { att: MailAttachment }) {
  return isImageAttachment(att) ? <ImageChip att={att} /> : <FileChip att={att} />;
}

function UnavailableChip({ att }: { att: MailAttachment }) {
  return (
    <span
      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-surface-dim/60 px-2.5 py-1 text-xs text-ink-muted"
      title={`${att.filename} (unavailable)`}
    >
      <Paperclip className="h-3 w-3 shrink-0" />
      <span className="truncate">{att.filename}</span>
      {att.sizeBytes > 0 && <span className="shrink-0 text-[10px]">({formatBytes(att.sizeBytes)})</span>}
    </span>
  );
}

function ImageChip({ att }: { att: MailAttachment }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const path = attachmentPath(att);

  useEffect(() => {
    let revoked = false;
    let made = "";
    api
      .fetchBlobUrl(path)
      .then((u) => {
        if (revoked) {
          URL.revokeObjectURL(u);
          return;
        }
        made = u;
        setBlobUrl(u);
      })
      .catch(() => setFailed(true));
    return () => {
      revoked = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path]);

  if (failed) return <UnavailableChip att={att} />;
  const sizeHint = att.sizeBytes > 0 ? ` (${formatBytes(att.sizeBytes)})` : "";
  if (!blobUrl) {
    return (
      <span
        className="block h-20 w-20 animate-pulse rounded-md border border-border bg-surface-dim/60"
        title={`${att.filename}${sizeHint}`}
        aria-label={`Loading ${att.filename}`}
      />
    );
  }
  return (
    <a
      href={blobUrl}
      target="_blank"
      rel="noopener noreferrer"
      title={`${att.filename}${sizeHint}`}
      className="group relative block overflow-hidden rounded-md border border-border bg-surface"
    >
      <img
        src={blobUrl}
        alt={att.filename}
        loading="lazy"
        className="h-20 w-20 object-cover transition-opacity group-hover:opacity-90"
      />
      <span className="absolute inset-x-0 bottom-0 truncate bg-black/55 px-1 py-0.5 text-[10px] text-white">
        {att.filename}
      </span>
    </a>
  );
}

function FileChip({ att }: { att: MailAttachment }) {
  const toast = useToast();
  const [opening, setOpening] = useState(false);

  const open = async () => {
    if (opening) return;
    setOpening(true);
    try {
      await openLoadedTab(() => api.fetchBlobUrl(attachmentPath(att), att.contentType || null), 60_000, att.filename);
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : "Couldn't open the attachment. Please try again.");
    } finally {
      setOpening(false);
    }
  };

  return (
    <button
      type="button"
      onClick={open}
      disabled={opening}
      aria-busy={opening}
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-surface-dim/40 px-2.5 py-1 text-xs text-ink/90 transition-colors hover:bg-surface-dim",
        opening && "opacity-60",
      )}
      title={opening ? `Opening ${att.filename}...` : att.filename}
    >
      <Paperclip className="h-3 w-3 shrink-0 text-ink-muted" />
      <span className="truncate">{att.filename}</span>
      {att.sizeBytes > 0 && (
        <span className="shrink-0 text-[10px] text-ink-muted">({formatBytes(att.sizeBytes)})</span>
      )}
    </button>
  );
}
