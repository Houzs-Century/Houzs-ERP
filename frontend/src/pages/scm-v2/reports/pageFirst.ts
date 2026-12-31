import { scrollerOf } from '../dragScroll';

/** The wheel turned down over a table that scrolls in a box of its own moves the page first, for as long as there is any of it:
 *  the table fills the screen before its rows go by under their headings (owner on the lists: 「看的list就很少了」,
 *  components/useFrozenTableHeader.ts). Turned up, sideways or to zoom, it is the browser's. */
export function pageFirst(box: HTMLElement): () => void {
  const onWheel = (e: WheelEvent) => {
    if (e.deltaY <= Math.abs(e.deltaX) || e.shiftKey || e.ctrlKey) return;
    const page = scrollerOf(box.parentElement, null);
    if (!page || page.scrollHeight - page.clientHeight - page.scrollTop <= 1) return;
    page.scrollTop += e.deltaY;
    e.preventDefault();
  };
  box.addEventListener('wheel', onWheel, { passive: false });
  return () => box.removeEventListener('wheel', onWheel);
}
