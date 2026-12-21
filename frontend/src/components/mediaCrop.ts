/** A crop area as fractions (0..1) of the image's width and height. */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CropPoint {
  x: number;
  y: number;
}

export type CropCorner = "nw" | "ne" | "sw" | "se";

export type CopyOutcome = "copied" | "downloaded" | "failed";

export const DEFAULT_CROP: CropRect = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };

const MIN_SIDE = 0.01;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Rect spanned by two points, clamped to the image. */
export function rectFromPoints(a: CropPoint, b: CropPoint): CropRect {
  const x1 = clamp01(Math.min(a.x, b.x));
  const y1 = clamp01(Math.min(a.y, b.y));
  const x2 = clamp01(Math.max(a.x, b.x));
  const y2 = clamp01(Math.max(a.y, b.y));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** The corner that stays still while `corner` is dragged. */
export function oppositeCorner(r: CropRect, corner: CropCorner): CropPoint {
  return {
    x: corner === "nw" || corner === "sw" ? r.x + r.w : r.x,
    y: corner === "nw" || corner === "ne" ? r.y + r.h : r.y,
  };
}

export function isUsableRect(r: CropRect): boolean {
  return r.w >= MIN_SIDE && r.h >= MIN_SIDE;
}

/** Whole-pixel source area of the image; `null` means the whole image. */
export function toPixelRect(
  r: CropRect | null,
  naturalWidth: number,
  naturalHeight: number,
): { sx: number; sy: number; sw: number; sh: number } {
  if (!r) return { sx: 0, sy: 0, sw: naturalWidth, sh: naturalHeight };
  const sx = Math.min(
    naturalWidth - 1,
    Math.max(0, Math.round(r.x * naturalWidth)),
  );
  const sy = Math.min(
    naturalHeight - 1,
    Math.max(0, Math.round(r.y * naturalHeight)),
  );
  const sw = Math.max(
    1,
    Math.min(naturalWidth - sx, Math.round(r.w * naturalWidth)),
  );
  const sh = Math.max(
    1,
    Math.min(naturalHeight - sy, Math.round(r.h * naturalHeight)),
  );
  return { sx, sy, sw, sh };
}

/** PNG of the chosen part of a loaded image. */
export function cropToPngBlob(
  img: HTMLImageElement,
  r: CropRect | null,
): Promise<Blob> {
  const { sx, sy, sw, sh } = toPixelRect(
    r,
    img.naturalWidth,
    img.naturalHeight,
  );
  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.reject(new Error("Canvas is not available"));
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Could not make the picture"))),
      "image/png",
    );
  });
}

export function canCopyImages(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.ClipboardItem === "function" &&
    "clipboard" in navigator &&
    typeof navigator.clipboard.write === "function"
  );
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Puts the PNG on the clipboard; where the browser cannot, downloads it instead.
 * The clipboard write is started before the PNG is ready so Safari still sees the click.
 */
export async function copyOrDownloadPng(
  png: Promise<Blob>,
  filename: string,
): Promise<CopyOutcome> {
  const made = png.then(
    () => true,
    () => false,
  );
  if (canCopyImages()) {
    const copied = await navigator.clipboard
      .write([new ClipboardItem({ "image/png": png })])
      .then(
        () => true,
        () => false,
      );
    if (copied) return (await made) ? "copied" : "failed";
  }
  try {
    downloadBlob(await png, filename);
    return "downloaded";
  } catch {
    return "failed";
  }
}

/** File name for a cropped copy: original name with "-crop.png". */
export function cropFileName(source: string): string {
  const base = (source.split("/").pop() || "picture").replace(
    /\.[a-z0-9]+$/i,
    "",
  );
  return `${base || "picture"}-crop.png`;
}
