import { createContext, useContext, useEffect, useRef } from "react";

/** What a computer page tells the phone's top bar about itself. */
export type FrameHead = { title: string; back: (() => void) | null };

export const PhoneFrameContext = createContext<((head: FrameHead | null) => void) | null>(null);

/** Hands the page's title and its own Back to the phone frame's bar. True when
 *  there is such a bar, so the page does not write them a second time. */
export function useFrameHead(title: string, back: (() => void) | null): boolean {
  const publish = useContext(PhoneFrameContext);
  const latest = useRef(back);
  latest.current = back;
  const hasBack = back !== null;
  useEffect(() => {
    if (!publish) return;
    publish({ title, back: hasBack ? () => latest.current?.() : null });
    return () => publish(null);
  }, [publish, title, hasBack]);
  return publish !== null;
}
