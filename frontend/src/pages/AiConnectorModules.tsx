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
              <th className="py-1 font-semibold">Routes (normal / high / never)</th>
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
