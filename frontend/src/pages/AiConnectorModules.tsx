import { useMemo, useState } from "react";
import { Button } from "../components/Button";
import { cn } from "../lib/utils";
import { Toggle } from "./AiConnectorAlerts";

export type ModuleRow = { module: string; normal: number; high: number; never: number; on: boolean; highEnabled: boolean };

/** The overview's `moduleSwitches` rows ({module, normal, high, never, on, highOn}) in the page's shape. */
export function moduleRows(raw: unknown): ModuleRow[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((r) => {
    const o = (r ?? {}) as Record<string, unknown>;
    return {
      module: String(o.module ?? ""),
      normal: Number(o.normal ?? 0),
      high: Number(o.high ?? 0),
      never: Number(o.never ?? 0),
      on: o.on === true,
      highEnabled: o.highOn === true,
    };
  });
}

const label = (m: string): string => m.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** One row per module: its normal-changes switch and, beside it, its high-risk switch (owner 2026-12-13). */
export function ModuleSwitches({ rows, master, busy, onToggle }: { rows: ModuleRow[]; master: boolean; busy: boolean; onToggle: (module: string, high: boolean, enabled: boolean) => void }) {
  if (rows.length === 0) return null;
  return (
    <div className="space-y-2 border-t border-border px-4 py-3 sm:px-5">
      <p className="text-[13px] text-ink-secondary">
        ERP changes by module, each off until you turn it on. They also need the switch above{master ? "" : " (now off)"}. High-risk covers cancels, voids, money, users and access, and mass sends: the person confirms in the chat, then approves it themselves on the ERP list on this page. Deleting or removing anything, sign-in, this page, webhooks, public links and file uploads are never possible.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[28rem] text-sm">
          <thead>
            <tr className="text-left text-xs text-ink-secondary">
              <th className="py-1 pr-3 font-semibold">Module</th>
              <th className="py-1 pr-3 font-semibold">Changes</th>
              <th className="py-1 pr-3 font-semibold">High-risk</th>
              <th className="py-1 font-semibold">Kinds of change (normal / high-risk / closed to AI)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.module} className="border-t border-border">
                <td className="py-1.5 pr-3 text-ink">{label(r.module)}</td>
                <td className="py-1.5 pr-3">
                  <input type="checkbox" aria-label={`${label(r.module)} changes`} className="h-4 w-4" checked={r.on} disabled={busy} onChange={(e) => onToggle(r.module, false, e.target.checked)} />
                </td>
                <td className="py-1.5 pr-3">
                  <input type="checkbox" aria-label={`${label(r.module)} high-risk changes`} className="h-4 w-4" checked={r.highEnabled} disabled={busy || r.high === 0} onChange={(e) => onToggle(r.module, true, e.target.checked)} />
                </td>
                <td className="py-1.5 text-ink-secondary">
                  {r.normal} / {r.high} / {r.never}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export type Level = "off" | "normal" | "high";
export type PlanRow = { module: string; label: string; group: string; normal: number; high: number; hasHigh: boolean; level: Level; help: string };
export type Plan = { rows: PlanRow[]; preset: "read" | "everyday" | "full" | "custom"; main: boolean };
export type SwitchSet = { module: string; normal: boolean; high: boolean };
export type Preset = "read" | "everyday" | "full";

/** The three one-tap levels the switch-plan API knows. */
export const PRESETS: { key: Preset; name: string; help: string }[] = [
  { key: "read", name: "Read-only", help: "The AI can look things up but change nothing." },
  { key: "everyday", name: "Everyday", help: "Normal changes in every module. No high-risk." },
  { key: "full", name: "Full access", help: "Everything, including high-risk. Each high-risk change still needs the person's own Approve." },
];

/** One row's wanted level as the API's switch pair (High implies Normal; High only where the row has high-risk changes). */
export const toSet = (module: string, level: Level, hasHigh: boolean): SwitchSet => {
  const lv = level === "high" && !hasHigh ? "normal" : level;
  return { module, normal: lv !== "off", high: lv === "high" };
};

const MINI = "h-8 whitespace-nowrap rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-ink hover:bg-surface-2 disabled:opacity-50";

function Seg({ label, sel, high, onClick, disabled }: { label: string; sel: boolean; high?: boolean; onClick: () => void; disabled: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={sel}
      disabled={disabled}
      onClick={onClick}
      className={cn("h-8 whitespace-nowrap rounded-md px-3 text-[13px] font-medium disabled:opacity-50", sel ? (high ? "bg-err text-white" : "bg-surface text-ink shadow-sm") : "text-ink-secondary")}
    >
      {label}
    </button>
  );
}

/** System › AI Connector › AI permissions (the AI Connector admin only): presets, the main switch and Off / Normal / + High-risk per module, all through /api/mcp-admin/admin/switch-plan. */
export function SwitchPlan({ plan, busy, onApply, onPreset, onMain }: { plan: Plan; busy: boolean; onApply: (list: SwitchSet[], what: string) => void; onPreset: (preset: Preset) => void; onMain: (on: boolean) => void }) {
  const [q, setQ] = useState("");
  const [onlyOn, setOnlyOn] = useState(false);
  const [confirmFull, setConfirmFull] = useState(false);
  const groups = useMemo(() => {
    const t = q.trim().toLowerCase();
    const by = new Map<string, PlanRow[]>();
    for (const r of plan.rows) {
      if (t && !r.label.toLowerCase().includes(t) && !r.module.includes(t)) continue;
      if (onlyOn && r.level === "off") continue;
      by.set(r.group, [...(by.get(r.group) ?? []), r]);
    }
    return [...by.entries()];
  }, [plan.rows, q, onlyOn]);
  const nOn = plan.rows.filter((r) => r.level !== "off").length;
  const highCapable = plan.rows.filter((r) => r.hasHigh).length;
  const setGroup = (rows: PlanRow[], level: Level, name: string) => onApply(rows.map((r) => toSet(r.module, level, r.hasHigh)), `${name}: all ${level === "off" ? "off" : level === "normal" ? "Normal" : "+ High-risk"}`);
  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-xl border border-border bg-surface p-4 sm:p-5" aria-labelledby="ai-presets">
        <h2 id="ai-presets" className="text-base font-semibold text-ink">One-tap setup</h2>
        <p className="mb-3 text-[13px] text-ink-secondary">Pick a level for every module at once. You can still fine-tune below.</p>
        {!plan.main && (
          <p role="note" className="mb-3 rounded-lg border border-border bg-surface-2 px-3 py-2 text-[13px] text-ink">
            The main switch is off. Everyday and Full access also turn it <b>on</b>; Read-only leaves it as it is.
          </p>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {PRESETS.map((p) => {
            const sel = plan.preset === p.key;
            return (
              <button
                key={p.key}
                type="button"
                aria-pressed={sel}
                disabled={busy}
                onClick={() => (p.key === "full" ? setConfirmFull(true) : onPreset(p.key))}
                className={cn("flex flex-col gap-1 rounded-lg border-2 px-4 py-3 text-left disabled:opacity-60", sel ? (p.key === "full" ? "border-err bg-err-bg" : "border-primary bg-primary-soft") : "border-border bg-surface")}
              >
                <span className={cn("flex items-center gap-2 text-sm font-semibold", p.key === "full" ? "text-err" : "text-ink")}>
                  {p.name}
                  {sel && <span className="rounded-full bg-primary px-2 text-[11px] text-white">Current</span>}
                </span>
                <span className="text-[13px] text-ink-secondary">{p.help}</span>
              </button>
            );
          })}
        </div>
        {plan.preset === "custom" && <p className="mt-2 text-[13px] text-ink-secondary">Current: <b className="text-ink">Custom</b>, set module by module below.</p>}
        {confirmFull && (
          <div role="alertdialog" aria-label="Confirm full access" className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-err/40 bg-err-bg p-3">
            <p className="min-w-0 flex-1 text-sm text-err">
              <b>Turn on high-risk for all {highCapable} modules?</b> The AI may then ask to cancel, void, change prices or record payments. Every one still needs the person to press Approve.
            </p>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setConfirmFull(false)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmFull(false);
                  onPreset("full");
                }}
              >
                Yes, turn on all
              </Button>
            </div>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-border bg-surface" aria-labelledby="ai-main">
        <div className="flex flex-wrap items-center gap-4 p-4 sm:p-5">
          <div className="min-w-0 flex-1">
            <h2 id="ai-main" className="text-base font-semibold text-ink">Allow the AI to make changes</h2>
            <p className="text-[13px] text-ink-secondary">
              {plan.main ? "On. The AI may change data only in the modules allowed below." : "Off. The AI can only read. Module settings are kept but do nothing."} Each change is shown to the person first and done only after they confirm.
            </p>
          </div>
          <Toggle on={plan.main} label="Allow the AI to make changes (main switch)" disabled={busy} onClick={() => onMain(!plan.main)} />
        </div>
        <div className={cn("flex flex-col gap-3 border-t border-border p-4 transition-opacity sm:p-5", plan.main ? "" : "opacity-50")} data-dimmed={!plan.main}>
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1">
              <h3 className="text-sm font-semibold text-ink">What the AI may change</h3>
              <p className="text-[13px] text-ink-secondary">
                {nOn} of {plan.rows.length} modules can change
              </p>
            </div>
            <label className="flex flex-col gap-0.5 text-xs text-ink-secondary">
              Find a module
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Purchasing" className="h-9 rounded-lg border border-border bg-surface px-3 text-sm text-ink" />
            </label>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" className="h-4 w-4" checked={onlyOn} onChange={(e) => setOnlyOn(e.target.checked)} />
              Only modules that are on
            </label>
          </div>
          <p className="text-xs text-ink-secondary">
            <b className="text-ink">Off</b> read only. <b className="text-ink">Normal</b> changes after a yes in the chat. <b className="text-err">+ High-risk</b> cancel, void, price, pay, approve, access, bulk: also needs the person&apos;s own Approve in the ERP. Nothing is ever deleted through the AI; sign-in, passwords and this page can never be changed.
          </p>
          {groups.map(([name, rows]) => (
            <div key={name}>
              <div className="flex flex-wrap items-center gap-2 border-b border-border pb-1.5 pt-2">
                <span className="flex-1 text-xs font-semibold uppercase tracking-wide text-ink-secondary">{name}</span>
                <button type="button" className={MINI} disabled={busy} onClick={() => setGroup(rows, "off", name)}>
                  All off
                </button>
                <button type="button" className={MINI} disabled={busy} onClick={() => setGroup(rows, "normal", name)}>
                  All Normal
                </button>
                {rows.some((r) => r.hasHigh) && (
                  <button type="button" className={cn(MINI, "text-err")} disabled={busy} onClick={() => setGroup(rows, "high", name)}>
                    All + High-risk
                  </button>
                )}
              </div>
              {rows.map((m) => (
                <div key={m.module} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border/60 py-2">
                  <div className="min-w-0 flex-1 basis-[220px]">
                    <div className="text-sm font-medium text-ink">{m.label}</div>
                    <div className="text-xs text-ink-secondary">{m.help}</div>
                  </div>
                  <div role="group" aria-label={`${m.label} access`} className="inline-flex gap-1 rounded-lg border border-border bg-surface-2 p-0.5">
                    <Seg label="Off" sel={m.level === "off"} disabled={busy} onClick={() => onApply([toSet(m.module, "off", m.hasHigh)], `${m.label}: Off`)} />
                    <Seg label="Normal" sel={m.level === "normal"} disabled={busy} onClick={() => onApply([toSet(m.module, "normal", m.hasHigh)], `${m.label}: Normal`)} />
                    {m.hasHigh ? (
                      <Seg label="+ High-risk" high sel={m.level === "high"} disabled={busy} onClick={() => onApply([toSet(m.module, "high", m.hasHigh)], `${m.label}: + High-risk`)} />
                    ) : (
                      <span className="inline-flex h-8 items-center px-2 text-xs text-ink-muted">no high-risk</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ))}
          {groups.length === 0 && <p className="py-2 text-sm text-ink-muted">No module matches.</p>}
        </div>
      </section>
    </div>
  );
}
