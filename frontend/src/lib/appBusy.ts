import { hasWorkInProgress } from "../mobile/workInProgress";
import { leaveGuardActive } from "./leaveGuard";
import { inMemoryOnly } from "./phonePlace";
import { savingOrJustSaved, stillTalkingToServer } from "./requestCorrelation";

const CURSOR = 'input:not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), textarea, select, [contenteditable]:not([contenteditable="false"])';
const COVER = ".fixed.inset-0:not(.hz-staff-page):not(.pointer-events-none)";
const SHUT = '[aria-hidden="true"], [hidden], .translate-x-full';

const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const DOINGS = ["click", "input", "change", "paste", "drop", "keydown"];
let touched = false;

function onDoing(e: Event): void {
  const el = e.target instanceof Element ? e.target : null;
  if (e.type === "click" && el?.closest("a[href]")) return;
  if (e.type === "keydown" && !el?.closest(FIELD)) return;
  touched = true;
}

/** Whatever the person does here, other than scroll or follow a link, keeps this screen until they are on another. */
export function watchTouches(): () => void {
  touched = (navigator as { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive === true;
  for (const type of DOINGS) document.addEventListener(type, onDoing, true);
  return () => {
    for (const type of DOINGS) document.removeEventListener(type, onDoing, true);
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

/** The person pressed for a reload: should the app ask first? */
export function shouldAskBeforeReload(): boolean {
  return hasWorkInProgress() || leaveGuardActive() || inMemoryOnly("job") || cameraLive() || savingOrJustSaved(performance.now());
}

/** The person is still on the page and did not ask: any doubt is busy. */
export function isPersonBusy(): boolean {
  return (
    touched ||
    shouldAskBeforeReload() ||
    inMemoryOnly("view") ||
    stillTalkingToServer(performance.now()) ||
    document.activeElement?.matches(CURSOR) === true ||
    Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]')).some((el) => el.value !== "") ||
    Array.from(document.querySelectorAll(COVER)).some((el) => !el.closest(SHUT))
  );
}
