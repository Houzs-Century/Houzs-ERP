import { isParkable, parkNamedPreview } from "./namedPreview";

export const POPUP_BLOCKED_MESSAGE =
  "Your browser blocked the new tab. Allow pop-ups for this site and try again.";

function tabShows(type: string): boolean {
  return /^(application\/pdf|image\/|text\/|video\/|audio\/)/i.test(type);
}

function saveAs(url: string, filename: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * Open a file the app has to load first (it needs the Bearer) in a new tab.
 * The tab is opened inside the click, before the await, so it is never a
 * blocked popup. With a `filename`, a PDF or image is shown from a server URL
 * ending in that name, so the tab title and Download / Save keep the name; a
 * file a tab cannot show is downloaded under that name and the tab closed. A
 * bare blob URL shows and saves as a GUID, so it is only the fallback.
 */
export async function openLoadedTab(
  load: () => Promise<string>,
  revokeAfterMs: number | null,
  filename: string | null,
): Promise<void> {
  const tab = window.open("", "_blank");
  if (!tab) throw new Error(POPUP_BLOCKED_MESSAGE);
  let url: string;
  try {
    url = await load();
  } catch (e) {
    tab.close();
    throw e;
  }
  tab.opener = null;
  const target = await namedTarget(url, filename);
  if (target === "downloaded") tab.close();
  else tab.location.href = target;
  if (revokeAfterMs !== null) window.setTimeout(() => URL.revokeObjectURL(url), revokeAfterMs);
}

async function namedTarget(url: string, filename: string | null): Promise<string> {
  if (!filename || !url.startsWith("blob:")) return url;
  let blob: Blob;
  try {
    blob = await (await fetch(url)).blob();
  } catch {
    return url;
  }
  if (isParkable(blob)) {
    const path = await parkNamedPreview(blob, filename);
    if (path) return path;
  }
  if (blob.type && !tabShows(blob.type)) {
    saveAs(url, filename);
    return "downloaded";
  }
  return url;
}
