const ascii = (b: Uint8Array, at: number, n: number): string => String.fromCharCode(...b.subarray(at, at + n));

function joined(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const ORIENTATION_TAG = 0x0112;

function exifOrientation(app1: Uint8Array): number {
  if (app1.length < 20 || ascii(app1, 0, 4) !== 'Exif') return 1;
  const tiff = new DataView(app1.buffer, app1.byteOffset + 6, app1.length - 6);
  const little = ascii(app1, 6, 2) === 'II';
  const ifd = tiff.getUint32(4, little);
  if (ifd + 2 > tiff.byteLength) return 1;
  const count = tiff.getUint16(ifd, little);
  for (let i = 0; i < count; i += 1) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > tiff.byteLength) return 1;
    if (tiff.getUint16(at, little) === ORIENTATION_TAG) return tiff.getUint16(at + 8, little);
  }
  return 1;
}

const orientationOnly = (value: number): Uint8Array => new Uint8Array([
  0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
  0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01,
  0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, value, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00,
]);

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const isRestart = (m: number): boolean => m >= 0xd0 && m <= 0xd7;

const JFIF_WITHOUT_PREVIEW = 14;

function keepsSegment(marker: number, payload: Uint8Array): boolean {
  if (marker === 0xe0) return ascii(payload, 0, 4) === 'JFIF' && payload.length === JFIF_WITHOUT_PREVIEW;
  if (marker === 0xee) return true;
  if (marker === 0xe2) return ascii(payload, 0, 11) === 'ICC_PROFILE';
  return !(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe;
}

function cleanJpeg(b: Uint8Array): Uint8Array | null {
  const kept: Uint8Array[] = [b.subarray(0, 2)];
  let orientation = 1;
  let scans = 0;
  let p = 2;
  while (p + 4 <= b.length) {
    const marker = b[p + 1];
    if (b[p] !== 0xff || marker === 0xff || marker === 0x00) {
      p += 1;
      continue;
    }
    if (marker === EOI) break;
    const end = p + 2 + ((b[p + 2] << 8) | b[p + 3]);
    if (end > b.length) return null;
    const payload = b.subarray(p + 4, end);
    if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(payload);
    if (marker !== SOS) {
      if (keepsSegment(marker, payload)) kept.push(b.subarray(p, end));
      p = end;
      continue;
    }
    let q = end;
    while (q + 1 < b.length && !(b[q] === 0xff && b[q + 1] !== 0x00 && !isRestart(b[q + 1]))) q += 1;
    kept.push(b.subarray(p, q + 1 < b.length ? q : b.length));
    scans += 1;
    p = q;
  }
  if (!scans) return null;
  kept.push(new Uint8Array([0xff, EOI]));
  if (orientation >= 2 && orientation <= 8) kept.splice(1, 0, orientationOnly(orientation));
  return joined(kept);
}

const WEBP_KEPT = new Set(['VP8X', 'ICCP', 'ANIM', 'ANMF', 'ALPH', 'VP8 ', 'VP8L']);
const WEBP_HAS_EXIF_OR_XMP = 0x0c;

function cleanWebp(b: Uint8Array): Uint8Array | null {
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  const pictureEnd = Math.min(b.length, 8 + view.getUint32(4, true));
  const kept: Uint8Array[] = [];
  let p = 12;
  while (p + 8 <= pictureEnd) {
    const size = view.getUint32(p + 4, true);
    const end = p + 8 + size + (size & 1);
    if (p + 8 + size > b.length) return null;
    const id = ascii(b, p, 4);
    if (WEBP_KEPT.has(id)) {
      const chunk = b.slice(p, end);
      if (id === 'VP8X') chunk[8] &= ~WEBP_HAS_EXIF_OR_XMP;
      kept.push(chunk);
    }
    p = end;
  }
  if (!kept.length) return null;
  const out = joined([b.slice(0, 12), ...kept]);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

const PNG_KEPT = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'pHYs']);

function cleanPng(b: Uint8Array): Uint8Array | null {
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  const kept: Uint8Array[] = [b.subarray(0, 8)];
  let p = 8;
  while (p + 12 <= b.length) {
    const end = p + 12 + view.getUint32(p, false);
    if (end > b.length) return null;
    const id = ascii(b, p + 4, 4);
    if (PNG_KEPT.has(id)) kept.push(b.subarray(p, end));
    if (id === 'IEND') return joined(kept);
    p = end;
  }
  return null;
}

/**
 * A photo without the data hidden beside its pixels: where and when it was taken, the phone, captions, a
 * preview, anything after the picture's end. Pixels and colour profile are untouched, and a JPEG keeps its
 * orientation so it is not shown on its side. Null when the bytes do not read as a JPEG, WebP or PNG.
 */
export function stripPhotoMetadata(b: Uint8Array): Uint8Array | null {
  if (b.length > 4 && b[0] === 0xff && b[1] === SOI) return cleanJpeg(b);
  if (b.length > 20 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return cleanWebp(b);
  if (b.length > 20 && ascii(b, 1, 3) === 'PNG') return cleanPng(b);
  return null;
}
