import { ArrowUpRight, Users } from "lucide-react";
import { labelForPath } from "../lib/routeLabels";
import { cn } from "../lib/utils";
import type { ActiveMember } from "../types";

const AVATAR_BG = ["bg-primary", "bg-primary-ink", "bg-ink-secondary"];

const DOC_TAIL = /^[A-Z]{2,4}-[A-Z0-9][A-Z0-9-]{3,}$/i;

function initialsOf(m: ActiveMember): string {
  const src = m.name?.trim() || m.email;
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

function minutesSince(lastSeenAt: string): number | null {
  const t = Date.parse(lastSeenAt.replace(" ", "T") + "Z");
  if (!Number.isFinite(t)) return null;
  return Math.round((Date.now() - t) / 60_000);
}

function sinceLabel(lastSeenAt: string): string {
  const mins = minutesSince(lastSeenAt);
  if (mins === null) return "";
  return mins <= 1 ? "now" : `${mins}m`;
}

function idleLabel(lastSeenAt: string): string {
  const mins = minutesSince(lastSeenAt);
  return mins === null ? "" : `${Math.max(mins, 2)}m idle`;
}

function whereLabel(m: ActiveMember): string {
  if (!m.last_path) return m.role_name;
  const label = labelForPath(m.last_path);
  const tail = m.last_path.split("/").filter(Boolean).pop() ?? "";
  return DOC_TAIL.test(tail) ? `${label} · ${tail.toUpperCase()}` : label;
}

export default function PresenceList({ online, awayList, loading, go }: {
  online: ActiveMember[];
  awayList: ActiveMember[];
  loading: boolean;
  go: (path: string) => void;
}) {
  const open = (m: ActiveMember) => {
    if (m.last_path) go(m.last_path);
  };

  return (
    <div
      role="dialog"
      aria-label="Team activity"
      className="absolute right-0 top-11 z-20 w-[360px] overflow-hidden rounded-lg border border-border bg-surface shadow-slab animate-fade-in"
    >
      <div className="flex items-center justify-between bg-primary px-4 py-3.5">
        <span className="font-mono text-[11px] uppercase tracking-wider text-white">
          Team activity
        </span>
        <span className="flex items-center gap-1.5">
          <span className="flex items-center gap-1.5 rounded-full bg-synced py-0.5 pl-1.5 pr-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-white">
            <span className="h-1.5 w-1.5 rounded-full bg-surface" />
            {online.length} online
          </span>
          {awayList.length > 0 && (
            <span className="flex items-center gap-1.5 rounded-full bg-surface-dim py-0.5 pl-1.5 pr-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-secondary">
              <span className="h-1.5 w-1.5 rounded-full bg-ink-muted" />
              {awayList.length} away
            </span>
          )}
        </span>
      </div>

      {loading && online.length === 0 && awayList.length === 0 ? (
        <div className="space-y-2 px-4 py-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-10 animate-pulse rounded-md bg-surface-dim" />
          ))}
        </div>
      ) : online.length === 0 && awayList.length === 0 ? (
        <div className="px-4 py-6 text-center">
          <Users size={20} className="mx-auto text-ink-muted" />
          <div className="mt-2 text-[13px] text-ink-secondary">
            No one else is here right now
          </div>
        </div>
      ) : (
        <>
          {online.length > 0 && (
            <>
              <div className="px-4 pb-1.5 pt-3">
                <span className="rounded-full bg-synced-bg px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-synced">
                  Active now
                </span>
              </div>
              <div className="px-1.5 pb-1.5">
                {online.map((m) => (
                  <div
                    key={m.id}
                    role={m.last_path ? "button" : undefined}
                    tabIndex={m.last_path ? 0 : undefined}
                    onClick={() => open(m)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") open(m);
                    }}
                    className={cn(
                      "group/row flex items-center gap-3 rounded-md px-2.5 py-2",
                      m.last_path
                        ? "cursor-pointer hover:bg-surface-dim"
                        : "cursor-default"
                    )}
                  >
                    <span className="relative shrink-0">
                      <span
                        className={cn(
                          "flex h-[30px] w-[30px] items-center justify-center rounded-md font-mono text-[10px] font-semibold text-white",
                          AVATAR_BG[m.id % AVATAR_BG.length]
                        )}
                      >
                        {initialsOf(m)}
                      </span>
                      <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-synced ring-2 ring-surface" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold text-ink">
                        {m.name || m.email}
                      </span>
                      <span className="block truncate text-[11px] text-ink-muted">
                        {whereLabel(m)}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-synced">
                      {m.last_path ? (
                        <>
                          <span className="group-hover/row:hidden">
                            {sinceLabel(m.last_seen_at)}
                          </span>
                          <ArrowUpRight
                            size={14}
                            className="hidden text-primary group-hover/row:block"
                          />
                        </>
                      ) : (
                        sinceLabel(m.last_seen_at)
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}

          {awayList.length > 0 && (
            <>
              <div className="border-t border-border-subtle px-4 pb-1.5 pt-2.5">
                <span className="rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  Away
                </span>
              </div>
              <div className="px-1.5 pb-1.5">
                {awayList.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center gap-3 rounded-md px-2.5 py-2 hover:bg-surface-2"
                  >
                    <span className="relative shrink-0">
                      <span className="flex h-[30px] w-[30px] items-center justify-center rounded-md border border-border bg-surface-dim font-mono text-[10px] font-semibold text-ink-secondary">
                        {initialsOf(m)}
                      </span>
                      <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-ink-muted bg-surface" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold text-ink-secondary">
                        {m.name || m.email}
                      </span>
                      <span className="block truncate text-[11px] text-ink-muted">
                        {whereLabel(m)}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                      {idleLabel(m.last_seen_at)}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}

      <div className="flex items-center justify-between border-t border-border-subtle bg-surface-2 px-4 py-2.5">
        <span className="text-[11px] text-ink-muted">
          Away after 2 min quiet · gone after 15
        </span>
        <button
          type="button"
          onClick={() => go("/team")}
          className="font-mono text-[10px] uppercase tracking-wider text-primary hover:text-primary-ink"
        >
          Manage access
        </button>
      </div>
    </div>
  );
}
