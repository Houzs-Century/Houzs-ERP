import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { failedForThisPage, PAGE_ALREADY_SAYS } from "../lib/unloadedData";

export function UnloadedNotice({ placement }: { placement: "page" | "phone" }) {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const failed = useSyncExternalStore(
    useCallback((onChange: () => void) => cache.subscribe(onChange), [cache]),
    () => cache.getAll().some(failedForThisPage),
  );
  const host = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState(false);

  useEffect(() => {
    const own = host.current;
    const page = placement === "phone" ? document.body : own?.parentElement;
    if (!failed || !own || !page) return;
    const read = () => {
      const without = page.textContent.replace(own.textContent, "");
      setSaid(PAGE_ALREADY_SAYS.test(without));
    };
    read();
    const watcher = new MutationObserver(read);
    watcher.observe(page, { childList: true, subtree: true, characterData: true });
    return () => watcher.disconnect();
  }, [failed, placement]);

  return (
    <div ref={host} className={placement === "phone" ? "fixed inset-x-0 top-0 z-[2000] pt-[env(safe-area-inset-top)] empty:hidden" : "empty:hidden"}>
      {failed && !said && (
        <div role="status" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-border bg-warning-bg px-4 py-2 text-[12.5px] text-warning-text">
          <span>Some information could not be loaded. What you see may not be complete.</span>
          <button type="button" className="min-h-8 font-semibold underline underline-offset-2" onClick={() => void client.refetchQueries({ predicate: failedForThisPage })}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
