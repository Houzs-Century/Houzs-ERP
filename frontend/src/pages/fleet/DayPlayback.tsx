import { useEffect, useMemo, useState } from "react";
import { fmtTime } from "../../../../shared/src/vendor/shared/format";
import { BTN_SEC } from "./FleetUi";

type PlayFix = { lat: number; lng: number; recorded_at: string; speed_kmh: number | null };

const STEP_MS = 400;
const MOVING_KMH = 3;

const moving = (f: PlayFix) => f.speed_kmh != null && f.speed_kmh >= MOVING_KMH;

/** A playback frame: one fix to show, and how long the lorry stood there when the frame starts a stop. */
export type PlayFrame = { at: number; stoppedMin: number | null };

/** The fixes playback steps through: every moving fix, plus one frame per stop (its first fix), so a
 *  long stop plays as one step instead of one step per 5-minute fix. */
export function playFrames(fixes: readonly PlayFix[]): PlayFrame[] {
  const out: PlayFrame[] = [];
  for (let i = 0; i < fixes.length; i++) {
    const f = fixes[i]!;
    const prev = i > 0 ? fixes[i - 1]! : null;
    const startsStop = !moving(f) && (prev == null || moving(prev));
    if (!moving(f) && !startsStop && i !== fixes.length - 1) continue;
    let stoppedMin: number | null = null;
    if (startsStop) {
      let j = i;
      while (j + 1 < fixes.length && !moving(fixes[j + 1]!)) j++;
      const mins = Math.round((Date.parse(fixes[j]!.recorded_at) - Date.parse(f.recorded_at)) / 60_000);
      stoppedMin = mins > 0 ? mins : null;
    }
    out.push({ at: i, stoppedMin });
  }
  return out;
}

const fmtStop = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`);

export function useDayPlayback<F extends PlayFix>(fixes: F[], resetKey: string) {
  const frames = useMemo(() => playFrames(fixes), [fixes]);
  const [idx, setIdx] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const last = frames.length - 1;
  useEffect(() => { setIdx(null); setPlaying(false); }, [resetKey]);
  useEffect(() => {
    if (!playing) return;
    // eslint-disable-next-line houzs/no-imperative-timers -- playback animation step, not a poller; cleared in cleanup
    const t = setInterval(() => setIdx((i) => {
      const next = Math.min((i ?? -1) + 1, last);
      if (next >= last) setPlaying(false);
      return next;
    }), STEP_MS);
    return () => clearInterval(t);
  }, [playing, last]);
  const at = idx == null ? null : Math.min(idx, last);
  const frame = at != null && at >= 0 ? frames[at] ?? null : null;
  return {
    playhead: frame ? fixes[frame.at]! : null,
    stoppedMin: frame?.stoppedMin ?? null,
    position: at ?? 0,
    last,
    playing,
    toggle: () => {
      if (playing) return setPlaying(false);
      if (at == null || at >= last) setIdx(0);
      setPlaying(true);
    },
    seek: (i: number) => { setPlaying(false); setIdx(i); },
  };
}

function playheadNote(p: ReturnType<typeof useDayPlayback>): string | null {
  if (p.stoppedMin != null) return ` · stopped ${fmtStop(p.stoppedMin)}`;
  const kmh = p.playhead?.speed_kmh;
  return kmh != null ? ` · ${Math.round(kmh)} km/h` : null;
}

export function PlaybackBar({ p, count }: { p: ReturnType<typeof useDayPlayback>; count: number }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#d9d3c6] bg-surface px-3 py-2">
      <button type="button" className={BTN_SEC} aria-label={p.playing ? "Pause playback" : "Play the day"} onClick={p.toggle}>
        {p.playing ? "Pause" : "Play"}
      </button>
      <input type="range" min={0} max={Math.max(p.last, 0)} value={p.position} aria-label="Playback position"
        onChange={(e) => p.seek(Number(e.target.value))} className="min-w-[160px] flex-1" />
      <span className="text-[12.5px] tabular-nums text-ink-muted">
        {p.playhead ? `${fmtTime(p.playhead.recorded_at)} MYT${playheadNote(p) ?? ""}` : `${count} fixes, stops play as one step`}
      </span>
    </div>
  );
}
