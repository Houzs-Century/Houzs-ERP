import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, X, FileText, Download, Crop, Check, AlertCircle } from "lucide-react";
import { api } from "../api/client";
import { MediaCropper } from "./MediaCropper";
import { copyOrDownloadPng, cropFileName, cropToPngBlob, type CopyOutcome, type CropRect } from "./mediaCrop";

const NOTICE: Record<CopyOutcome, string> = {
  copied: "Copied. Press Ctrl+V to paste it into WhatsApp, email or a document.",
  downloaded: "This browser can't copy pictures. The part was downloaded instead.",
  failed: "Could not copy or download this picture. Please try again.",
};

export interface MediaItem {
  r2_key: string;
  content_type?: string | null;
  caption?: string | null;
}

/**
 * Fullscreen previewer for R2-backed assets — images render inline with
 * prev/next nav, anything else (PDF / xlsx / docx) shows a centred
 * filename + Download button so the user can open it in a new tab.
 *
 * Mirrors the StaffLightbox pattern in ServiceCases. Navigation jumps
 * through image items only; non-image items show standalone.
 */
export function MediaLightbox({
  items,
  index,
  onChange,
  onClose,
  baseUrl,
  badge,
}: {
  items: MediaItem[];
  index: number;
  onChange: (i: number) => void;
  onClose: () => void;
  baseUrl: string;
  badge?: string;
}) {
  const mediaIndices = useMemo(
    () =>
      items
        .map((a, i) => {
          const t = a.content_type || "";
          return t.startsWith("image/") || t.startsWith("video/") ? i : -1;
        })
        .filter((i) => i >= 0),
    [items]
  );
  const currentMediaPos = mediaIndices.indexOf(index);
  const item = items[index];
  const isImage = !!item && (item.content_type || "").startsWith("image/");
  const isVideo = !!item && (item.content_type || "").startsWith("video/");
  const isPdf = !!item && ((item.content_type || "").includes("pdf") || /\.pdf$/i.test(item.r2_key));
  // PDFs render inline via <iframe> — but MOBILE browsers (Android Chrome in
  // particular) have no inline PDF viewer, so the iframe paints an EMPTY box:
  // reported as "sales can't see the file in Unfilled plan" (owner 2026-09-01).
  // On phone-sized screens fall back to the file card (name + Open/Download).
  // `matchMedia` is optional-chained and falls back to innerWidth — the same
  // shape hooks/useSmallViewport.ts uses — because the test DOM does not define
  // it and an unguarded call threw for EVERY item type, PDF or not.
  const desktopView =
    typeof window !== "undefined" &&
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- lib.dom types matchMedia as always present; the test DOM does not define it and an unguarded call threw for every item type (CI run 33636445782).
    (window.matchMedia?.("(min-width: 768px)").matches ?? window.innerWidth >= 768) &&
    !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const pdfInline = desktopView;
  const [url, setUrl] = useState<string | null>(null);
  const [cropping, setCropping] = useState(false);
  const [copying, setCopying] = useState(false);
  const [notice, setNotice] = useState<CopyOutcome | null>(null);

  const go = useCallback(
    (delta: number) => {
      if (currentMediaPos < 0 || mediaIndices.length === 0) return;
      const nextPos =
        (currentMediaPos + delta + mediaIndices.length) % mediaIndices.length;
      onChange(mediaIndices[nextPos]);
    },
    [currentMediaPos, mediaIndices, onChange]
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (cropping) {
        if (e.key === "Escape") setCropping(false);
        return;
      }
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, onClose, cropping]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    if (!item) return;
    setUrl(null);
    setCropping(false);
    setNotice(null);
    let revoked = false;
    api
      .fetchBlobUrl(`${baseUrl}/${item.r2_key}`, item.content_type)
      .then((u) => {
        if (!revoked) setUrl(u);
        else URL.revokeObjectURL(u);
      })
      .catch(() => {});
    return () => {
      revoked = true;
      if (url) URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.r2_key, baseUrl]);

  if (!item || typeof document === "undefined") return null;

  const copyPart = (rect: CropRect | null, img: HTMLImageElement) => {
    setCopying(true);
    setNotice(null);
    void copyOrDownloadPng(cropToPngBlob(img, rect), cropFileName(item.r2_key)).then((outcome) => {
      setCopying(false);
      setNotice(outcome);
      if (outcome !== "failed") setCropping(false);
    });
  };

  const extLabel = (() => {
    const m = item.r2_key.match(/\.([a-z0-9]+)$/i);
    return m ? m[1].toUpperCase() : "FILE";
  })();

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 backdrop-blur-sm animate-fade-in"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="absolute inset-x-0 top-0 flex items-center justify-between gap-3 px-4 py-3 text-white sm:px-6 sm:py-4"
        onClick={(e) => e.stopPropagation()}
      >
        {cropping ? (
          <div className="flex items-center gap-2 text-[13px] font-medium text-white/80">
            <Crop size={16} /> Drag on the photo to choose the part to copy
          </div>
        ) : (
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-[2pt]">
            {badge && (
              <span className="rounded-full border border-white/30 px-2 py-0.5 font-semibold">
                {badge}
              </span>
            )}
            {(isImage || isVideo) && mediaIndices.length > 1 && (
              <span className="font-mono text-[10px] text-white/60">
                {currentMediaPos + 1} / {mediaIndices.length}
              </span>
            )}
          </div>
        )}
        <div className="flex items-center gap-2">
          {isImage && desktopView && !cropping && (
            <button
              type="button"
              onClick={() => {
                setNotice(null);
                setCropping(true);
              }}
              disabled={!url}
              className="inline-flex items-center gap-1.5 rounded-full bg-white/10 py-2 pl-3 pr-3.5 text-[13px] font-semibold text-white transition-colors hover:bg-white/20 disabled:opacity-50"
            >
              <Crop size={16} /> Crop &amp; copy
            </button>
          )}
          {!cropping && (
            <button
              onClick={() => {
                const name = item.caption || item.r2_key.split("/").pop() || "download";
                void api.downloadFile(`${baseUrl}/${item.r2_key}`, name).catch(() => {});
              }}
              aria-label="Download"
              title="Download"
              className="rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
            >
              <Download size={18} />
            </button>
          )}
          <button
            onClick={onClose}
            aria-label="Close"
            className="rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      {(isImage || isVideo) && mediaIndices.length > 1 && !cropping && (
        <>
          <button
            onClick={(e) => {
              e.stopPropagation();
              go(-1);
            }}
            aria-label="Previous"
            className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20 sm:left-6"
          >
            <ChevronLeft size={22} />
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              go(1);
            }}
            aria-label="Next"
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20 sm:right-6"
          >
            <ChevronRight size={22} />
          </button>
        </>
      )}

      {cropping && url ? (
        <MediaCropper
          src={url}
          alt={item.caption || ""}
          busy={copying}
          onCancel={() => setCropping(false)}
          onCopy={copyPart}
        />
      ) : (
        <div
          className="relative flex max-h-[90vh] max-w-[92vw] items-center justify-center"
          onClick={(e) => e.stopPropagation()}
        >
          {isImage ? (
            url ? (
              <img
                src={url}
                alt={item.caption || ""}
                className="max-h-[88vh] max-w-[92vw] select-none object-contain shadow-2xl"
                draggable={false}
              />
            ) : (
              <div className="flex h-64 w-64 items-center justify-center rounded bg-white/5 text-white/60">
                Loading…
              </div>
            )
          ) : isVideo ? (
            url ? (
              <video
                src={url}
                controls
                autoPlay
                playsInline
                className="max-h-[88vh] max-w-[92vw] rounded shadow-2xl"
              />
            ) : (
              <div className="flex h-64 w-64 items-center justify-center rounded bg-white/5 text-white/60">
                Loading…
              </div>
            )
          ) : isPdf && pdfInline ? (
            url ? (
              <iframe
                src={url}
                title={item.caption || "PDF"}
                className="h-[88vh] w-[92vw] max-w-[1000px] rounded bg-surface shadow-2xl"
              />
            ) : (
              <div className="flex h-64 w-64 items-center justify-center rounded bg-white/5 text-white/60">
                Loading…
              </div>
            )
          ) : (
            <div className="flex flex-col items-center gap-4 rounded-xl bg-white/5 px-10 py-12 text-white">
              <FileText size={60} className="text-white/70" />
              <div className="text-center">
                <div className="text-[16px] font-bold">{item.caption || extLabel + " file"}</div>
                <div className="mt-1 text-[11px] uppercase tracking-[2pt] text-white/60">
                  {extLabel}
                </div>
              </div>
              {url && (
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 rounded-md bg-white/10 px-4 py-2 text-[13px] font-semibold uppercase tracking-wide text-white transition-colors hover:bg-white/20"
                >
                  <FileText size={15} /> Open
                </a>
              )}
            </div>
          )}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="absolute bottom-14 left-1/2 flex -translate-x-1/2 items-center gap-2.5 whitespace-nowrap rounded-full bg-white py-2.5 pl-3 pr-2 text-[13px] font-medium text-ink shadow-2xl animate-fade-in"
          onClick={(e) => e.stopPropagation()}
        >
          <span
            className={`inline-flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full text-white ${
              notice === "copied" ? "bg-synced" : "bg-err"
            }`}
          >
            {notice === "copied" ? <Check size={14} /> : <AlertCircle size={14} />}
          </span>
          {NOTICE[notice]}
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss"
            className="rounded-full p-1 text-ink/60 hover:bg-black/5"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {item.caption && (isImage || isVideo) && !cropping && (
        <div
          className="absolute inset-x-0 bottom-0 px-4 py-3 text-center text-[11px] text-white/70 sm:py-4"
          onClick={(e) => e.stopPropagation()}
        >
          {item.caption}
        </div>
      )}
    </div>,
    document.body
  );
}
