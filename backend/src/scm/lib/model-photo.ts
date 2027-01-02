/** Where a model's photo lies in R2, and the address the ERP and the 2990 POS open it by. */
export function modelPhotoAt(modelId: string, photoId: string, ext: string): { key: string; url: string } {
  const key = `product-models/${modelId}/${photoId}.${ext}`;
  return { key, url: `/product-models/${modelId}/photo/${encodeURIComponent(key)}` };
}

/** The R2 key behind a model's photo_url; null when it is none of the ERP's own. */
export function modelPhotoKey(photoUrl: string, modelId: string): string | null {
  const prefix = `/product-models/${modelId}/photo/`;
  const idx = photoUrl.indexOf(prefix);
  if (idx === -1) return null;
  const encoded = photoUrl.slice(idx + prefix.length);
  let decoded: string;
  try { decoded = decodeURIComponent(encoded); } catch { return null; }
  if (!decoded.startsWith(`product-models/${modelId}/`)) return null;
  return decoded;
}
