import { createContext, useContext } from "react";

/** What "Full page" opens from the screen now showing. */
export const FullPageContext = createContext<{ to: string | null; open: (to: string) => void } | null>(null);

/** Opens the computer page, with everything on it, inside the phone frame. */
export function FullPageButton({ to }: { to?: string }) {
  const page = useContext(FullPageContext);
  const target = to ?? page?.to;
  if (!page || !target) return null;
  return (
    <button type="button" className="tinybtn" style={{ minHeight: 36, flex: "none" }} onClick={() => page.open(target)}>
      Full page
    </button>
  );
}
