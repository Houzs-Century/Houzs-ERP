import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../lib/utils";

/** The row a table shows instead of data, centred in the part of a wide table that is on screen. */
export function DataTableMessageRow({
  colSpan,
  scale,
  className,
  children,
}: {
  colSpan: number;
  scale: number;
  className: string;
  children: ReactNode;
}) {
  const pinRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const scroller = pinRef.current?.closest("table")?.parentElement;
    if (!scroller) return;
    const measure = () => setWidth(scroller.clientWidth);
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(scroller);
    return () => ro?.disconnect();
  }, []);
  return (
    <tr>
      <td colSpan={colSpan} className="p-0">
        <div ref={pinRef} className={cn("sticky left-0", width > 0 && "w-0")}>
          <div className={cn("px-3 text-center text-sm", className)} style={width > 0 ? { width, zoom: 1 / scale } : undefined}>
            {children}
          </div>
        </div>
      </td>
    </tr>
  );
}
