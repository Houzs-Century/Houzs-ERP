const EDGE_PX = 56;
const STEP_PX = 18;

const scrollerOf = (list: HTMLElement): HTMLElement | null => {
  for (let el: HTMLElement | null = list; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
};

/** While a row of `list` is dragged, what the list scrolls in goes with the mouse: near its top or its foot, and over what
 *  covers the list's upper rows, as a page's title does. That is the list itself or the nearest around it: a page of the app
 *  scrolls inside its frame, never the window. */
export function scrollWhileDragging({ clientX, clientY, target }: Pick<DragEvent, 'clientX' | 'clientY' | 'target'>, list: HTMLElement | null): void {
  const box = list && scrollerOf(list);
  if (!box) return;
  const { top, bottom } = box.getBoundingClientRect();
  const under = list.getBoundingClientRect();
  const covered = !list.contains(target as Node) && clientY > under.top && clientX > under.left && clientX < under.right;
  if (clientY < top + EDGE_PX || (covered && clientY < (top + bottom) / 2)) box.scrollTop -= STEP_PX;
  else if (clientY > bottom - EDGE_PX) box.scrollTop += STEP_PX;
}
