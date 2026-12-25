import { useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { Copy } from "lucide-react";
import {
  DEFAULT_CROP,
  isUsableRect,
  oppositeCorner,
  rectFromPoints,
  type CropCorner,
  type CropPoint,
  type CropRect,
} from "./mediaCrop";

type Drag = { anchor: CropPoint; before: CropRect };

const CORNERS: CropCorner[] = ["nw", "ne", "sw", "se"];

const pct = (v: number) => `${v * 100}%`;

const BAR_BTN =
  "inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-semibold text-white transition-colors disabled:opacity-50";

/** Crop step of MediaLightbox: drag a box on the photo, then copy that part or the whole photo. */
export function MediaCropper({
  src,
  alt,
  busy,
  onCancel,
  onCopy,
}: {
  src: string;
  alt: string;
  busy: boolean;
  onCancel: () => void;
  onCopy: (rect: CropRect | null, img: HTMLImageElement) => void;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  const drag = useRef<Drag | null>(null);
  const [rect, setRect] = useState<CropRect>(DEFAULT_CROP);

  const toPoint = (e: ReactPointerEvent): CropPoint => {
    const img = imgRef.current;
    if (!img) return { x: 0, y: 0 };
    const b = img.getBoundingClientRect();
    return {
      x: b.width ? (e.clientX - b.left) / b.width : 0,
      y: b.height ? (e.clientY - b.top) / b.height : 0,
    };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (busy || e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    if ("setPointerCapture" in el) el.setPointerCapture(e.pointerId);
    const p = toPoint(e);
    const corner = (e.target as HTMLElement).dataset.corner as
      CropCorner | undefined;
    if (corner) {
      drag.current = { anchor: oppositeCorner(rect, corner), before: rect };
    } else {
      drag.current = { anchor: p, before: rect };
      setRect(rectFromPoints(p, p));
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    setRect(rectFromPoints(d.anchor, toPoint(e)));
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d && !isUsableRect(rect)) setRect(d.before);
  };

  const copy = (whole: boolean) => {
    const img = imgRef.current;
    if (img) onCopy(whole ? null : rect, img);
  };

  const right = rect.x + rect.w;
  const bottom = rect.y + rect.h;

  return (
    <>
      <div
        className="relative flex max-h-[90vh] max-w-[92vw] items-center justify-center"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="relative cursor-crosshair touch-none select-none leading-none"
          data-testid="crop-area"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <img
            ref={imgRef}
            src={src}
            alt={alt}
            draggable={false}
            className="max-h-[80vh] max-w-[92vw] select-none object-contain shadow-2xl"
          />
          <div
            className="pointer-events-none absolute inset-x-0 top-0 bg-black/55"
            style={{ height: pct(rect.y) }}
          />
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/55"
            style={{ height: pct(1 - bottom) }}
          />
          <div
            className="pointer-events-none absolute left-0 bg-black/55"
            style={{
              top: pct(rect.y),
              height: pct(rect.h),
              width: pct(rect.x),
            }}
          />
          <div
            className="pointer-events-none absolute right-0 bg-black/55"
            style={{
              top: pct(rect.y),
              height: pct(rect.h),
              width: pct(1 - right),
            }}
          />
          <div
            className="pointer-events-none absolute border-2 border-white"
            data-testid="crop-box"
            style={{
              left: pct(rect.x),
              top: pct(rect.y),
              width: pct(rect.w),
              height: pct(rect.h),
            }}
          />
          {CORNERS.map((c) => (
            <div
              key={c}
              data-corner={c}
              className={`absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-[3px] bg-white shadow ${
                c === "nw" || c === "se"
                  ? "cursor-nwse-resize"
                  : "cursor-nesw-resize"
              }`}
              style={{
                left: pct(c === "nw" || c === "sw" ? rect.x : right),
                top: pct(c === "nw" || c === "ne" ? rect.y : bottom),
              }}
            />
          ))}
        </div>
      </div>
      <div
        className="absolute inset-x-0 bottom-0 flex justify-center gap-2.5 px-4 py-4"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className={`${BAR_BTN} bg-white/10 hover:bg-white/20`}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => copy(true)}
          disabled={busy}
          className={`${BAR_BTN} bg-white/10 hover:bg-white/20`}
        >
          <Copy size={16} /> Copy whole photo
        </button>
        <button
          type="button"
          onClick={() => copy(false)}
          disabled={busy}
          className={`${BAR_BTN} bg-primary hover:bg-primary/90`}
        >
          <Copy size={16} /> {busy ? "Copying..." : "Copy selected part"}
        </button>
      </div>
    </>
  );
}
