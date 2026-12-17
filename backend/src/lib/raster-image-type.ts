const RASTER_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/avif",
]);

/** The upload's raster image type, or null for anything else (SVG, HTML, XML, a missing header). Security audit ERP-26. */
export function rasterImageType(header: string | null | undefined): string | null {
  const type = (header ?? "").split(";")[0].trim().toLowerCase();
  return RASTER_IMAGE_TYPES.has(type) ? type : null;
}

/** Headers for serving a stored photo: a raster type is kept, anything else (an object stored before the allow-list) goes out as a download. */
export function servePhotoType(headers: Headers): void {
  const stored = rasterImageType(headers.get("content-type"));
  headers.set("content-type", stored ?? "application/octet-stream");
  if (!stored) headers.set("content-disposition", "attachment");
  headers.set("X-Content-Type-Options", "nosniff");
}
