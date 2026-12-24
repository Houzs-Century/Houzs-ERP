import { useEffect, useState, type ReactElement } from "react";
import { api } from "../api/client";

/** The file one AI card carries, as the approvals endpoint reports it. */
export type ApprovalFile = { name: string; mime: string; bytes: number; image: boolean };

/** How big the file is, in the words the person uses. */
export const fileSizeText = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** `front.png, PNG, 240 KB` */
export function fileLine(f: ApprovalFile): string {
  const kind = f.mime.replace(/^image\//, "").replace("jpeg", "JPG").replace(/^application\/pdf$/, "PDF").toUpperCase();
  return `${f.name}, ${kind}, ${fileSizeText(f.bytes)}`;
}

/** Why there is no picture to look at, or null when there should be one. */
export function noPhotoReason(it: { id: string; file?: ApprovalFile; blocked?: string; forOwner?: unknown }): string | null {
  if (it.blocked) return "The file is not shown to you: this change needs a right you don't have.";
  if (it.forOwner) return "The file is only shown to the person it was proposed for.";
  if (it.file && !it.file.image) return "This file is not a picture, so there is nothing to show here.";
  return null;
}

type State = { url: string } | { problem: string } | null;

/** Said when the person has not actually seen what goes in, whether the bytes never arrived or the browser would not draw them. */
export const UNSEEN = "The photo could not be shown. Do not approve this until you have seen it.";

/**
 * The photo on one of the person's own AI cards, fetched from that card's own file endpoint. The bytes are still
 * only in the pending row, so this is the one place the person can see WHAT goes in before they approve it
 * (owner 2026-12-24). A card that is someone else's, or whose values are kept from this person, shows words
 * instead of a picture; so does a file that is not a picture at all.
 */
export function ApprovalPhoto({ it }: { it: { id: string; file?: ApprovalFile; blocked?: string; forOwner?: unknown } }): ReactElement | null {
  const f = it.file;
  const why = noPhotoReason(it);
  const show = Boolean(f && f.image && !why);
  const [state, setState] = useState<State>(null);
  useEffect(() => {
    if (!show) return undefined;
    let url = "";
    let gone = false;
    api
      .fetchBlobUrl(`/api/mcp-admin/me/approvals/${encodeURIComponent(it.id)}/file`, f?.mime ?? null)
      .then((got) => {
        url = got;
        if (gone) URL.revokeObjectURL(got);
        else setState({ url: got });
      })
      .catch(() => {
        if (!gone) setState({ problem: UNSEEN });
      });
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [show, it.id, f?.mime]);
  if (!f) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-ink-secondary">File: {fileLine(f)}</p>
      {why && <p className="text-xs text-ink-muted">{why}</p>}
      {show && state === null && <p className="text-xs text-ink-muted">Loading the photo…</p>}
      {show && state !== null && "problem" in state && <p className="text-xs text-err">{state.problem}</p>}
      {show && state !== null && "url" in state && (
        <img
          src={state.url}
          alt={`The photo this change would add: ${f.name}`}
          onError={() => setState({ problem: UNSEEN })}
          className="max-h-72 w-auto max-w-full self-start rounded border border-border object-contain"
        />
      )}
    </div>
  );
}
