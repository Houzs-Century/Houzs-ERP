import { lazy, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Users } from "lucide-react";
import { usePresence } from "../hooks/usePresence";
import { cn } from "../lib/utils";
import { LazySlot } from "./LazySlot";

const PresenceList = lazy(() => import("./PresenceList"));

/**
 * "Who's online" — compact header control (owner design iteration 2026-07-27,
 * screenshot round 3: "应该是这样的").
 *
 * A 36px Users button between the global search and the bell. Popover:
 * petrol "Team activity" header with a solid-green "N online" chip and a
 * pale "M away" chip; an ACTIVE NOW list whose rows deep-link to the page
 * each teammate is on (the 60s heartbeat reports the tab's pathname); an
 * AWAY list (quiet 2–15 min, tab hidden/idle) that is informational only;
 * and a footer with the idle rule + Manage access → /team.
 * The current user is excluded (the profile chip shows your own state).
 *
 * Data rides the existing usePresence singleton — mounting this adds ZERO
 * requests (PresencePanel in the sidebar shares the same poll).
 */

export function PresenceButton() {
  const { members, away, loading } = usePresence();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const location = useLocation();

  const online = members.filter((m) => !m.is_self);
  const awayList = away.filter((m) => !m.is_self);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        btnRef.current?.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    setOpen(false);
  }, [location.key]);

  const go = (path: string) => {
    setOpen(false);
    navigate(path);
  };

  return (
    <div ref={wrapRef} className="group relative shrink-0">
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={`${online.length} teammates online`}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn(
          "relative flex h-9 w-9 items-center justify-center rounded-md border transition-colors focus:outline-none focus:ring-2 focus:ring-primary/40",
          open
            ? "border-primary bg-primary-soft"
            : "border-border bg-surface hover:border-border-strong hover:bg-surface-dim"
        )}
      >
        <Users
          size={16}
          className={open ? "text-primary-ink" : "text-ink-secondary"}
        />
        {!loading && online.length > 0 && (
          <span className="absolute -right-1.5 -top-1.5 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-synced px-1 font-mono text-[10px] font-semibold text-white ring-2 ring-surface">
            {online.length}
          </span>
        )}
      </button>

      {!open && (
        <span className="pointer-events-none absolute right-0 top-11 z-20 whitespace-nowrap rounded-md bg-ink px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-wider text-white opacity-0 shadow-slab transition-opacity delay-[400ms] group-hover:opacity-100">
          {online.length} teammates online
        </span>
      )}

      {open && (
        <LazySlot resetKey="presence-list" fallback={null}>
          <PresenceList online={online} awayList={awayList} loading={loading} go={go} />
        </LazySlot>
      )}
    </div>
  );
}
