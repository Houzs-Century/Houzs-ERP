export const PRINT_PREVIEW_CACHE = "houzs-print-preview";

export async function dropPrintPreviews(): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    await caches.delete(PRINT_PREVIEW_CACHE);
  } catch (error) {
    console.warn("[print-preview] could not clear the saved previews", error);
  }
}
