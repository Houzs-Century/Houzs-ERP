import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

export type HeroTone = "good" | "bad" | null;

export function OverviewHero({ caption, children }: { caption: ReactNode; children: ReactNode }) {
  return (
    <section className="relative overflow-hidden rounded-2xl bg-sidebar px-4 py-4 text-sidebar-ink shadow-slab sm:px-7 sm:py-5">
      <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full opacity-50 blur-2xl" style={{ background: "radial-gradient(circle, rgba(22,105,95,0.6), transparent 70%)" }} />
      <div className="relative">
        <div className="text-[12px] font-semibold text-accent-bright">{caption}</div>
        {children}
      </div>
    </section>
  );
}

const COLS = { 3: "sm:grid-cols-3", 4: "lg:grid-cols-4", 5: "lg:grid-cols-5", 6: "sm:grid-cols-3 xl:grid-cols-6" } as const;
export const HeroFigures = ({ cols, children }: { cols: keyof typeof COLS; children: ReactNode }) => (
  <div className={cn("mt-2.5 grid grid-cols-2 gap-x-4 gap-y-3.5 sm:gap-x-6", COLS[cols])}>{children}</div>
);

export function HeroFigure({ label, value, sub, tone, onClick }: { label: string; value: string; sub: ReactNode; tone: HeroTone; onClick: (() => void) | null }) {
  const body = (
    <>
      <span className="block text-[12px] font-semibold text-sidebar-ink/75">{label}</span>
      <span className={cn("mt-0.5 block whitespace-nowrap font-display text-[18px] font-bold leading-tight tabular-nums sm:text-[22px]", tone === "bad" ? "text-[#f0a39b]" : tone === "good" ? "text-[#8fe0b5]" : "text-sidebar-ink")}>{value}</span>
      {sub && <span className="mt-0.5 block text-[12px] leading-snug text-sidebar-ink/75">{sub}</span>}
    </>
  );
  return onClick
    ? <button type="button" onClick={onClick} className="flex min-w-0 flex-col items-start rounded-lg text-left transition-colors hover:bg-white/5">{body}</button>
    : <div className="min-w-0">{body}</div>;
}
