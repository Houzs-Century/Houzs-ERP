import { hasUnsavedInput, hasUnsavedWork, onUnsavedWorkReleased } from "../lib/unsavedWork";

const FIELDS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const NOT_WORK = /^(hidden|submit|button|reset|image|search|file)$/;
const OVERLAYS = '.sheet-bd, [role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';
const TYPED = /^(text|number|tel|email|url)$/;
const LOOKUP = /^\s*(search|filter|find)/i;
const SHUT = '[aria-hidden="true"], [hidden], .translate-x-full';

const fields = new Map<HTMLElement, { before: string; edited: boolean }>();
const picked = new Set<HTMLElement>();

function onPick(e: Event) {
  const el = e.target;
  if (el instanceof HTMLInputElement && el.type === "file") picked.add(el);
  else if (e.type === "drop" && el instanceof HTMLElement && (e as DragEvent).dataTransfer?.files.length) picked.add(el);
}

export function hasPickedFiles(): boolean {
  picked.forEach((el) => {
    if (!el.isConnected) picked.delete(el);
  });
  return picked.size > 0;
}

function isTick(el: HTMLElement): el is HTMLInputElement {
  return el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio");
}

function valueOf(el: HTMLElement): string {
  if (isTick(el)) return String(el.checked);
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    return el.value;
  }
  return el.textContent.trim();
}

function fieldOf(e: Event): HTMLElement | null {
  const el = e.target;
  if (!(el instanceof HTMLElement) || !el.matches(FIELDS)) return null;
  if (el instanceof HTMLInputElement && NOT_WORK.test(el.type)) return null;
  return el.getAttribute("role") === "searchbox" ? null : el;
}

function onFocus(e: Event) {
  const el = fieldOf(e);
  if (el && !fields.has(el)) fields.set(el, { before: valueOf(el), edited: false });
}

function onEdit(e: Event) {
  const el = fieldOf(e);
  if (!el) return;
  const known = fields.get(el);
  if (known) known.edited = true;
  else fields.set(el, { before: isTick(el) ? String(el.defaultChecked) : "", edited: true });
}

/** Remember what each form field held before the person changed it. */
export function watchFields(): () => void {
  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("input", onEdit, true);
  document.addEventListener("change", onEdit, true);
  document.addEventListener("click", onPick, true);
  document.addEventListener("change", onPick, true);
  document.addEventListener("drop", onPick, true);
  return () => {
    document.removeEventListener("click", onPick, true);
    document.removeEventListener("change", onPick, true);
    document.removeEventListener("drop", onPick, true);
    picked.clear();
    document.removeEventListener("focusin", onFocus, true);
    document.removeEventListener("input", onEdit, true);
    document.removeEventListener("change", onEdit, true);
    fields.clear();
  };
}

function isFormText(el: HTMLElement): boolean {
  if (el instanceof HTMLSelectElement) return false;
  if (el instanceof HTMLInputElement && !TYPED.test(el.type)) return false;
  return !LOOKUP.test(el.getAttribute("placeholder") || el.getAttribute("aria-label") || "");
}

/** True when a field of a form, not a search box or a filter, holds new text. */
export function hasTypedFormText(): boolean {
  return hasTypedText(isFormText);
}

function hasTypedText(counts: (el: HTMLElement) => boolean = () => true): boolean {
  let typed = false;
  fields.forEach(({ before, edited }, el) => {
    if (!el.isConnected) fields.delete(el);
    else if (!counts(el)) return;
    else if (valueOf(el) !== before || (edited && el === document.activeElement)) typed = true;
  });
  return typed;
}

/** Declared, picked or typed: something the person put in. */
export function hasEnteredWork(): boolean {
  return hasUnsavedInput() || hasPickedFiles() || hasTypedText();
}

/** True while replacing the page's tree would lose something: declared unsaved
 *  work, an open sheet or dialog, or a field the person has filled in. */
export function hasWorkInProgress(): boolean {
  return (
    hasUnsavedWork(window.location) ||
    hasPickedFiles() ||
    Array.from(document.querySelectorAll(OVERLAYS)).some((el) => !el.closest(SHUT)) ||
    hasTypedText()
  );
}

/** Call `check` whenever work in progress may just have ended. */
export function watchForWorkFinished(check: () => void): () => void {
  let stopped = false;
  const later = () => queueMicrotask(() => {
    if (!stopped) check();
  });
  const dom = new MutationObserver(later);
  dom.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "aria-hidden", "hidden", "open"],
  });
  document.addEventListener("focusout", later, true);
  document.addEventListener("change", later, true);
  const offRelease = onUnsavedWorkReleased(later);
  return () => {
    stopped = true;
    dom.disconnect();
    document.removeEventListener("focusout", later, true);
    document.removeEventListener("change", later, true);
    offRelease();
  };
}
