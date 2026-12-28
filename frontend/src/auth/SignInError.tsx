import type { ReactNode } from "react";

export function SignInError({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="rounded-md border border-err/40 bg-err-bg px-3 py-2 text-[12.5px] leading-snug text-err"
    >
      {children}
    </div>
  );
}
