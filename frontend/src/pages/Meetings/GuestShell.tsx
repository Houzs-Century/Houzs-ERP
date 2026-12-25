import type { ReactElement, ReactNode } from "react";

export function GuestShell({ children, isWide = false }: { children: ReactNode; isWide?: boolean }): ReactElement {
  return (
    <div className="min-h-[100dvh] bg-bg px-4 pb-28 lg:pb-12">
      <div className={`mx-auto flex w-full flex-col gap-4 pt-6 ${isWide ? "max-w-[1120px]" : "max-w-[560px]"}`}>{children}</div>
    </div>
  );
}
