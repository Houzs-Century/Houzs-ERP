/** How far down a position:fixed box inside the app starts while the update bar
 *  has its row at the top (index.css moves the app frame with a transform). */
export function fixedOffsetTop(el: Element): number {
  const frame = el.closest("[data-app-frame]");
  return frame && getComputedStyle(frame).transform !== "none" ? frame.getBoundingClientRect().top : 0;
}
