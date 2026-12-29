const EDGE_PX = 56;
const STEP_PX = 18;

/** The nearest that scrolls up and down, from `from` outwards and short of `within` (null: however far out). A page of the app
 *  scrolls inside its frame, never the window. */
export function scrollerOf(from: HTMLElement | null, within: HTMLElement | null): HTMLElement | null {
  for (let el = from; el && el !== within; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
}

/** While a row of `list` is dragged, what the list scrolls in goes with the mouse: near its top or its foot, and over what
 *  covers the list's upper rows, as a page's title does. That is the list itself or the nearest around it, and the box a table
 *  in the list has of its own, under headings that stay in sight: down the page goes first and then the box, up the box first. */
export function scrollWhileDragging({ clientX, clientY, target }: Pick<DragEvent, 'clientX' | 'clientY' | 'target'>, list: HTMLElement | null): void {
  if (!list) return;
  const under = list.getBoundingClientRect();
  const covered = !list.contains(target as Node) && clientY > under.top && clientX > under.left && clientX < under.right;
  const boxes = [scrollerOf(list.querySelector('tbody'), list), scrollerOf(list, null)].filter((box) => box !== null);
  const inSight = boxes.map((box, i) => {
    const edges = boxes.slice(i).map((b) => b.getBoundingClientRect());
    return { box, top: Math.max(...edges.map((e) => e.top)), bottom: Math.min(...edges.map((e) => e.bottom)) };
  });
  const up = inSight.find(({ box, top, bottom }) => box.scrollTop > 1
    && (clientY < top + Math.max(EDGE_PX, parseFloat(getComputedStyle(box).scrollPaddingTop) || 0) || (covered && clientY < (top + bottom) / 2)));
  const down = [...inSight].reverse().find(({ box, bottom }) => box.scrollHeight - box.clientHeight - box.scrollTop > 1 && clientY > bottom - EDGE_PX);
  if (up) up.box.scrollTop -= STEP_PX;
  else if (down) down.box.scrollTop += STEP_PX;
}
