import { useEffect, useMemo, useState } from "react";
import { fmtTime } from "../../../../shared/src/vendor/shared/format";
import { cn } from "../../lib/utils";
import { BTN_SEC } from "./FleetUi";
import { PLAY_SPEEDS, fmtStopped, playPlan, stepMs, type PlaySpeed } from "./dayPlaybackModel";

type PlayFix = { lat: number; lng: number; recorded_at: string; speed_kmh: number | null };

export function useDayPlayback<F extends PlayFix>(fixes: F[], resetKey: string) {
  const plan = useMemo(() => playPlan(fixes), [fixes]);
  const steps = plan.steps;
  const [step, setStep] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaySpeed>(1);
  const lastStep = Math.max(steps.length - 1, 0);
  useEffect(() => { setStep(null); setPlaying(false); }, [resetKey]);
  useEffect(() => {
    if (!playing) return;
    // eslint-disable-next-line houzs/no-imperative-timers -- playback animation step, not a poller; cleared in cleanup
    const t = setTimeout(() => setStep((i) => {
      const next = Math.min((i ?? -1) + 1, lastStep);
      if (next >= lastStep) setPlaying(false);
      return next;
    }), stepMs(fixes, steps, (step ?? -1) + 1) / speed);
    return () => clearTimeout(t);
  }, [playing, lastStep, speed, step, fixes, steps]);
  const at = step == null || steps.length === 0 ? null : Math.min(step, lastStep);
  const fixIdx = at == null ? null : steps[at]!;
  return {
    playhead: fixIdx != null ? fixes[fixIdx]! : null,
    position: fixIdx ?? 0,
    step: at ?? 0,
    stoppedMin: at != null ? plan.stoppedMin.get(at) ?? null : null,
    last: lastStep,
    playing,
    speed,
    setSpeed,
    toggle: () => {
      if (playing) return setPlaying(false);
      if (at == null || at >= lastStep) setStep(0);
      setPlaying(true);
    },
    seek: (i: number) => { setPlaying(false); setStep(i); },
  };
}

/** The replay controls. `label` set makes it one slim line with that label in front, for a spot above a map. */
export function PlaybackBar({ p, count, label }: { p: ReturnType<typeof useDayPlayback>; count: number; label: string | null }) {
  const slim = label != null;
  return (
    <div className={slim ? "flex flex-wrap items-center gap-2" : "flex flex-wrap items-center gap-3 rounded-xl border border-[#d9d3c6] bg-surface px-3 py-2"}>
      {slim && <span className="text-[11.5px] font-semibold text-ink-secondary">{label}</span>}
      <button type="button" className={slim ? "rounded-full border border-border px-2.5 py-0.5 text-[11.5px] font-semibold text-ink hover:bg-surface-2" : BTN_SEC} aria-label={p.playing ? "Pause playback" : "Play the day"} onClick={p.toggle}>
        {p.playing ? "Pause" : "Play"}
      </button>
      <span className="inline-flex overflow-hidden rounded-full border border-border text-[11.5px]" role="group" aria-label="Playback speed">
        {PLAY_SPEEDS.map((v) => (
          <button key={v} type="button" aria-pressed={p.speed === v} onClick={() => p.setSpeed(v)}
            className={cn(slim ? "px-2 py-0.5" : "px-2.5 py-1", p.speed === v ? "bg-ink font-semibold text-surface" : "text-ink-secondary")}>
            {v}x
          </button>
        ))}
      </span>
      <input type="range" min={0} max={p.last} value={p.step} aria-label="Playback position"
        onChange={(e) => p.seek(Number(e.target.value))} className="min-w-[160px] flex-1" />
      <span className={cn("tabular-nums text-ink-muted", slim ? "text-[11.5px]" : "text-[12.5px]")}>
        {p.playhead ? `${fmtTime(p.playhead.recorded_at)} MYT${p.stoppedMin != null ? ` · Stopped ${fmtStopped(p.stoppedMin)}` : p.playhead.speed_kmh != null ? ` · ${Math.round(p.playhead.speed_kmh)} km/h` : ""}` : `${count} fixes`}
      </span>
    </div>
  );
}
