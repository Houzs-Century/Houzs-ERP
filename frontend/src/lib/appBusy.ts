import { DOING_EVENTS } from "../hooks/useNewVersionOnPageChange";
import { hasEnteredWork, hasWorkInProgress } from "../mobile/workInProgress";
import { leaveGuardActive } from "./leaveGuard";
import { inMemoryOnly } from "./phonePlace";
import { saveOnTheWay, stillTalkingToServer } from "./requestCorrelation";
import { isEditorUrl } from "./unsavedWork";

const CURSOR = 'input:not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), textarea, select, [contenteditable]:not([contenteditable="false"])';
const COVER = ".fixed.inset-0:not(.hz-staff-page):not(.pointer-events-none)";
const SHUT = '[aria-hidden="true"], [hidden], .translate-x-full';

const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
let touched = false;

function onDoing(e: Event): void {
  const el = e.target instanceof Element ? e.target : null;
  if (el?.closest("[data-update-bar]")) return;
  if (e.type === "click" && el?.closest("a[href]")) return;
  if (e.type === "keydown" && !el?.closest(FIELD)) return;
  touched = true;
}

/** Whatever the person does here, other than scroll or follow a link, keeps this screen until they are on another. */
export function watchTouches(earlier: Event[]): () => void {
  touched = false;
  earlier.forEach(onDoing);
  for (const type of DOING_EVENTS) document.addEventListener(type, onDoing, true);
  return () => {
    for (const type of DOING_EVENTS) document.removeEventListener(type, onDoing, true);
    touched = false;
  };
}

/** Another screen is on show: the address changed, or a screen or tab held in memory did. */
export function clearTouched(): void {
  touched = false;
}

function cameraLive(): boolean {
  return Array.from(document.querySelectorAll("video")).some(
    (video) => (video.srcObject as MediaStream | null | undefined)?.active === true,
  );
}

/** The person pressed for a reload: should the app ask first? Only when something could be lost. */
export function shouldAskBeforeReload(): boolean {
  return (
    hasEnteredWork() ||
    (touched && (inMemoryOnly("job") || isEditorUrl(window.location))) ||
    leaveGuardActive() ||
    cameraLive() ||
    saveOnTheWay()
  );
}

/** The app's own question is part of the update bar: answering it is not doing something on the screen. */
export async function askingAside<T>(ask: () => Promise<T>): Promise<T> {
  const before = touched;
  try {
    return await ask();
  } finally {
    touched = before;
  }
}

/** The person is still on the page and did not ask: any doubt is busy. */
export function isPersonBusy(): boolean {
  return (
    touched ||
    shouldAskBeforeReload() ||
    hasWorkInProgress() ||
    inMemoryOnly("job") ||
    inMemoryOnly("view") ||
    stillTalkingToServer(performance.now()) ||
    document.activeElement?.matches(CURSOR) === true ||
    Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]')).some((el) => el.value !== "") ||
    Array.from(document.querySelectorAll(COVER)).some((el) => !el.closest(SHUT))
  );
}
