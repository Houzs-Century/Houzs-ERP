const EDGE_PX = 56;
const STEP_PX = 18;

const scrollerOf = (from: HTMLElement | null, within: HTMLElement | null): HTMLElement | null => {
  for (let el = from; el && el !== within; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
};

/** While a row of `list` is dragged, what the list scrolls in goes with the mouse: near its top or its foot, and over what
 *  covers the list's upper rows, as a page's title does. That is the list itself or the nearest around it: a page of the app
 *  scrolls inside its frame, never the window. A box inside the list, its table's own with the headings that stay in sight,
 *  goes before that, for as long as it can. */
export function scrollWhileDragging({ clientX, clientY, target }: Pick<DragEvent, 'clientX' | 'clientY' | 'target'>, list: HTMLElement | null): void {
  if (!list) return;
  const under = list.getBoundingClientRect();
  const covered = !list.contains(target as Node) && clientY > under.top && clientX > under.left && clientX < under.right;
  const boxes = [scrollerOf(list.querySelector('tbody'), list), scrollerOf(list, null)].filter((box) => box !== null);
  for (const [i, box] of boxes.entries()) {
    const inSight = boxes.slice(i).map((b) => b.getBoundingClientRect());
    const top = Math.max(...inSight.map((r) => r.top));
    const bottom = Math.min(...inSight.map((r) => r.bottom));
    const headings = parseFloat(getComputedStyle(box).scrollPaddingTop) || 0;
    const up = clientY < top + Math.max(EDGE_PX, headings) || (covered && clientY < (top + bottom) / 2);
    const left = up ? box.scrollTop : box.scrollHeight - box.clientHeight - box.scrollTop;
    if (left <= 1 || (!up && clientY <= bottom - EDGE_PX)) continue;
    box.scrollTop += up ? -STEP_PX : STEP_PX;
    return;
  }
}
