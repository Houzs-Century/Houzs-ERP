import { useCallback, useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { api } from "../api/client";
import { cn } from "../lib/utils";

export type AlertTypeRow = { key: string; name: string; to: string; module: string; on: boolean; mine: boolean };
export type AlertRun = { day: string; people: number; sent: number; deferred: number; hidden: number };
export type AlertsView = { isAdmin: boolean; allowed: boolean; types: AlertTypeRow[]; rules: { label: string; value: string }[]; runs: AlertRun[] };

const CARD = "rounded-xl border border-border bg-surface";

/** A small on / off switch in the page's own tokens. */
export function Toggle({ on, label, disabled, onClick }: { on: boolean; label: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn("relative h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50", on ? "bg-primary" : "bg-border-strong")}
    >
      <span className={cn("absolute top-0.5 h-5 w-5 rounded-full bg-surface shadow transition-all", on ? "left-[22px]" : "left-0.5")} />
    </button>
  );
}

/** Loads /api/mcp-admin/alerts and changes one switch at a time. */
export function useAlerts() {
  const [data, setData] = useState<AlertsView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    void api
      .get<AlertsView>("/api/mcp-admin/alerts", { signal: ctl.signal })
      .then(setData)
      .catch((e: unknown) => {
        if (!ctl.signal.aborted) setErr(e instanceof Error ? e.message : String(e));
      });
    return () => ctl.abort();
  }, []);
  const change = useCallback(async (path: "/api/mcp-admin/admin/alerts" | "/api/mcp-admin/me/alerts", key: string, on: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      await api.put(path, { type: key, on });
      const field = path.endsWith("/me/alerts") ? "mine" : "on";
      setData((d) => (d ? { ...d, types: d.types.map((t) => (t.key === key ? { ...t, [field]: on } : t)) } : d));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);
  return { data, err, busy, change };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** System > AI Connector > Alerts: the admin's switch per type (company-wide) and everyone's own switches. */
export function AiConnectorAlerts() {
  const { data, err, busy, change } = useAlerts();
  if (!data) return err ? <p className="text-sm text-err">Could not load the alerts: {err}</p> : null;
  const companyOn = data.types.filter((t) => t.on);
  const last = data.runs.at(0);
  return (
    <div className="space-y-4">
      {err && <p className="text-sm text-err" role="alert">{err}</p>}
      {data.isAdmin && (
        <section className={CARD} aria-labelledby="ai-alerts-company">
          <div className="flex items-center gap-2 px-4 pt-4 sm:px-5">
            <Bell className="h-4 w-4 text-primary" aria-hidden />
            <h2 id="ai-alerts-company" className="text-sm font-semibold text-ink">Alerts for the company</h2>
          </div>
          <p className="px-4 pb-2 text-[13px] text-ink-secondary sm:px-5">The ERP tells the person responsible, in the notification bell. Each type is off until you turn it on; each person can turn off their own.</p>
          {data.types.map((t) => (
            <div key={t.key} className="flex items-center gap-4 border-t border-border px-4 py-2.5 sm:px-5">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-ink">{t.name}</div>
                <div className="text-xs text-ink-secondary">To: {t.to}</div>
              </div>
              <Toggle on={t.on} label={`${t.name} for the company`} disabled={busy} onClick={() => void change("/api/mcp-admin/admin/alerts", t.key, !t.on)} />
            </div>
          ))}
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 border-t border-border px-4 py-3 text-[13px] sm:grid-cols-[auto_1fr] sm:px-5">
            {data.rules.map((r) => (
              <div key={r.label} className="contents">
                <dt className="font-medium text-ink">{r.label}</dt>
                <dd className="text-ink-secondary">{r.value}</dd>
              </div>
            ))}
            <dt className="font-medium text-ink">Last run</dt>
            <dd className="text-ink-secondary">{last ? `${last.day}: ${plural(last.sent, "alert")} to ${`${last.people} ${last.people === 1 ? "person" : "people"}`}${last.deferred ? `, ${last.deferred} held for the next day` : ""}` : "Not yet"}</dd>
          </dl>
        </section>
      )}
      <section className={CARD} aria-labelledby="ai-alerts-mine">
        <h2 id="ai-alerts-mine" className="px-4 pt-4 text-sm font-semibold text-ink sm:px-5">My alerts</h2>
        <p className="px-4 pb-2 text-[13px] text-ink-secondary sm:px-5">
          Alerts about documents you are responsible for, in the notification bell. Turning one off only affects you.{data.allowed ? "" : " You need AI Connector access to get them: they are checked with your own login."}
        </p>
        {companyOn.length === 0 ? (
          <p className="border-t border-border px-4 py-3 text-[13px] text-ink-secondary sm:px-5">No alerts are switched on for the company yet.</p>
        ) : (
          companyOn.map((t) => (
            <div key={t.key} className="flex items-center gap-4 border-t border-border px-4 py-2.5 sm:px-5">
              <div className="min-w-0 flex-1 text-sm font-medium text-ink">{t.name}</div>
              <Toggle on={t.mine} label={`${t.name} for me`} disabled={busy} onClick={() => void change("/api/mcp-admin/me/alerts", t.key, !t.mine)} />
            </div>
          ))
        )}
      </section>
    </div>
  );
}
