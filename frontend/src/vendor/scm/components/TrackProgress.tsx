const TEAL = "rgb(22,105,95)";

/** Four dots on a line, filled up to `at`. */
export function TrackProgress({ steps, at }: { steps: readonly string[]; at: number }) {
  return (
    <div className="relative">
      <div className="absolute left-[12.5%] right-[12.5%] top-[6px] h-[2px] bg-border" />
      <div className="absolute left-[12.5%] top-[6px] h-[2px]" style={{ width: `${(at / 3) * 75}%`, background: TEAL }} />
      <div className="relative flex">
        {steps.map((s, i) => (
          <div key={s} className="flex w-1/4 flex-col items-center">
            <div className="h-3 w-3 rounded-full border-2" style={{ background: i <= at ? TEAL : "#fff", borderColor: i <= at ? TEAL : "rgb(208,212,204)" }} />
            <div className={`mt-1 text-[11px] ${i === at ? "font-semibold text-ink" : "text-ink-muted"}`}>{s}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
