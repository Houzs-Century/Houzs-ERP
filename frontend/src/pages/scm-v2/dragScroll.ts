const EDGE_PX = 56;
const STEP_PX = 18;

/** While something is dragged: near the top or the foot of what scrolls, it scrolls. `box`: one that scrolls by itself, before the window. */
export function scrollWhileDragging({ clientY }: Pick<DragEvent, 'clientY'>, box: HTMLElement | null): void {
  const r = box?.getBoundingClientRect();
  if (box && r && box.scrollHeight > box.clientHeight) {
    if (clientY < r.top + EDGE_PX) box.scrollTop -= STEP_PX;
    else if (clientY > r.bottom - EDGE_PX) box.scrollTop += STEP_PX;
  }
  if (clientY < EDGE_PX) window.scrollBy(0, -STEP_PX);
  else if (clientY > window.innerHeight - EDGE_PX) window.scrollBy(0, STEP_PX);
}
