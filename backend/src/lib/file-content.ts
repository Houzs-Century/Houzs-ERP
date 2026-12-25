const HEIF_BRANDS: Record<string, string> = {
  heic: "image/heic", heix: "image/heic", heim: "image/heic", heis: "image/heic", hevc: "image/heic", hevx: "image/heic",
  mif1: "image/heif", msf1: "image/heif", avif: "image/avif", avis: "image/avif",
};

/** What a file is by its first bytes, whatever it is called; null when it is none of the kinds uploads take. */
export function fileTypeOf(bytes: ArrayBuffer | Uint8Array): string | null {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1024));
  const text = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && text(1, 4) === "PNG") return "image/png";
  if (text(0, 4) === "GIF8") return "image/gif";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
  if (text(0, 2) === "BM") return "image/bmp";
  if (text(0, 4) === "II*\u0000" || text(0, 4) === "MM\u0000*") return "image/tiff";
  if (text(0, 4) === "PK\u0003\u0004" || text(0, 4) === "PK\u0005\u0006") return "application/zip";
  const box = text(4, 8);
  if (box === "ftyp") {
    const brand = text(8, 12);
    if (brand === "M4A ") return null;
    return HEIF_BRANDS[brand] ?? (brand === "qt  " ? "video/quicktime" : "video/mp4");
  }
  if (box === "moov" || box === "mdat" || box === "wide") return "video/quicktime";
  if (text(0, 1024).includes("%PDF-")) return "application/pdf";
  return null;
}

/** The picture type of an upload, or null for anything that is not a picture a camera or screenshot makes. */
export async function pictureTypeOf(file: Blob | ArrayBuffer): Promise<string | null> {
  const type = fileTypeOf(file instanceof ArrayBuffer ? file : await file.slice(0, 1024).arrayBuffer());
  return type?.startsWith("image/") ? type : null;
}

export const NOT_A_PICTURE = "That file is not a picture. Take or choose a photo and try again.";
export const NOT_A_LOGO = "That file is not a PNG or JPG picture. Choose another file.";
