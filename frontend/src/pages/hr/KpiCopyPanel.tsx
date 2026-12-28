import { useMemo, useState } from "react";
import { ResizableDrawer } from "../../components/ResizableDrawer";
import { useToast } from "../../hooks/useToast";
import { fmtDate, fmtSen } from "../../../../shared/src/vendor/shared/format";
import type { KpiRole } from "../../vendor/shared/hr-kpi";
import { errText } from "../pos-admin/posAdminUi";
import { Segmented } from "../scm-v2/fleet/ui";
import { hrPrimaryBtn, hrSecondaryBtn } from "./HrPageHeader";
import { Tag } from "./HrTablePage";
import type { KpiPerson } from "./hrApi";

const ROLES: readonly KpiRole[] = ["SUPERVISOR", "STAFF"];
const ROLE_LABEL: Record<KpiRole, string> = { SUPERVISOR: "Supervisor", STAFF: "Storekeeper" };

/** The pay scale a person starts on: a supervisor's position takes the supervisor amounts, everyone else the storekeeper ones. */
export const defaultPayScale = (position: string | null | undefined): KpiRole => (/supervisor/i.test(position ?? "") ? "SUPERVISOR" : "STAFF");

/** What the payslip pays of a KPI amount: a leaver only gets the share for the days they were employed. */
export const paidSen = (amountSen: number, share: KpiPerson["share"]): number => (share ? Math.round((amountSen * share.days) / share.of) : amountSen);

/** Why a leaver gets less than the full amount. */
export const leaverNote = (resignedOn: string | null, share: KpiPerson["share"]): string | null => (share ? `Left ${fmtDate(resignedOn)}, paid ${share.days} of ${share.of} days` : null);

export type KpiCopyPerson = { id: number; name: string; empNo: string; position: string; role: KpiRole; status: "DRAFT" | "CONFIRMED" | null; share: KpiPerson["share"]; note: string | null };

/** Copies one person's KPI scores to other people as drafts, showing what each would be paid. */
export function KpiCopyPanel({ from, people, amountFor, save, onSaved, onClose }: {
  from: string;
  people: KpiCopyPerson[];
  amountFor: (role: KpiRole) => number;
  save: (employeeId: number, role: KpiRole) => Promise<unknown>;
  onSaved: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [roles, setRoles] = useState<ReadonlyMap<number, KpiRole>>(new Map());
  const [failures, setFailures] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const roleOf = (p: KpiCopyPerson): KpiRole => roles.get(p.id) ?? p.role;
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? people.filter((p) => `${p.name} ${p.empNo} ${p.position}`.toLowerCase().includes(q)) : people;
  }, [people, search]);
  const groups = useMemo(() => {
    const byPosition = new Map<string, KpiCopyPerson[]>();
    for (const p of shown) byPosition.set(p.position, [...(byPosition.get(p.position) ?? []), p]);
    return [...byPosition].sort(([a], [b]) => a.localeCompare(b));
  }, [shown]);
  const scales = ROLES.map((role): readonly [KpiRole, string] => [role, `${ROLE_LABEL[role]} ${fmtSen(amountFor(role))}`]);
  const chosen = people.filter((p) => ticked.has(p.id) && p.status !== "CONFIRMED");
  const total = chosen.reduce((sum, p) => sum + paidSen(amountFor(roleOf(p)), p.share), 0);

  const tick = (ids: number[], on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      for (const id of ids) if (on) next.add(id); else next.delete(id);
      return next;
    });
  const pay = (ids: number[], role: KpiRole) =>
    setRoles((prev) => {
      const next = new Map(prev);
      for (const id of ids) next.set(id, role);
      return next;
    });

  async function onSave() {
    setBusy(true);
    const results = await Promise.allSettled(chosen.map((p) => save(p.id, roleOf(p))));
    setBusy(false);
    const failed = chosen.flatMap((p, i) => {
      const r = results[i];
      return r.status === "rejected" ? [{ id: p.id, text: `${p.name}: ${errText(r.reason, "Could not save the KPI.")}` }] : [];
    });
    onSaved();
    setFailures(failed.map((f) => f.text));
    setTicked(new Set(failed.map((f) => f.id)));
    if (failed.length === 0) {
      toast.success(`Saved ${chosen.length} KPI ${chosen.length === 1 ? "draft" : "drafts"}`);
      onClose();
    }
  }

  return (
    <ResizableDrawer
      onClose={onClose}
      title="Copy scores to others"
      subtitle={`From ${from}`}
      storageKey="hr-kpi-copy-drawer"
      defaultWidth={640}
      footer={
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[12px] text-ink-secondary">{chosen.length} selected · KPI allowance <span className="font-money font-semibold text-accent">{fmtSen(total)}</span></span>
          <span className="ml-auto flex gap-2">
            <button type="button" className={hrSecondaryBtn} disabled={busy} onClick={onClose}>Back</button>
            <button type="button" className={hrPrimaryBtn} disabled={busy || chosen.length === 0} onClick={() => void onSave()}>{busy ? "Saving" : "Save as drafts"}</button>
          </span>
        </div>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <p className="text-[12px] text-ink-secondary">Tick a position to choose everyone in it, then pick what that position is paid. Each person gets these scores as a draft you can still adjust. Nothing is paid until you press Confirm &amp; pay for that person.</p>
        {failures.length > 0 && (
          <div role="alert" className="rounded-lg bg-err-bg px-3 py-2 text-[12px] text-err">
            <span className="font-semibold">Not saved:</span>
            {failures.map((f) => <span key={f} className="block">{f}</span>)}
          </div>
        )}
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or position" aria-label="Search people" className="h-9 w-full rounded-md border border-border bg-surface-2 px-2.5 text-[12px] text-ink focus:border-primary focus:outline-none" />
        {groups.length === 0 && <p className="rounded-xl border border-border px-3 py-6 text-center text-[12px] text-ink-muted">No one matches this search.</p>}
        {groups.map(([position, members]) => {
          const open = members.filter((p) => p.status !== "CONFIRMED");
          const ids = open.map((p) => p.id);
          const inUse = new Set(open.map(roleOf));
          return (
            <section key={position} aria-label={position} className="overflow-hidden rounded-xl border border-border">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface px-3 py-2">
                <label className="flex min-h-9 min-w-[180px] flex-1 items-center gap-2.5 text-[12.5px] font-bold text-ink">
                  <input type="checkbox" checked={open.length > 0 && open.every((p) => ticked.has(p.id))} disabled={busy || open.length === 0} onChange={(e) => tick(ids, e.target.checked)} aria-label={`All ${position}`} />
                  {position} <span className="font-normal text-ink-muted">({members.length})</span>
                </label>
                {open.length > 0 && (
                  <Segmented<KpiRole | ""> label={`Pay scale for all ${position}`} value={inUse.size === 1 ? [...inUse][0] : ""} options={scales} onChange={(role) => role && pay(ids, role)} />
                )}
              </div>
              <ul>
                {members.map((p) => {
                  const paid = p.status === "CONFIRMED";
                  return (
                    <li key={p.id} className="flex min-h-[48px] flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border-subtle px-3 py-1.5 last:border-b-0">
                      <label className="flex min-h-9 min-w-[180px] flex-1 items-center gap-2.5">
                        <input type="checkbox" checked={ticked.has(p.id) && !paid} disabled={paid || busy} onChange={(e) => tick([p.id], e.target.checked)} aria-label={p.name} />
                        <span className="min-w-0">
                          <span className="block truncate text-[12.5px] font-semibold text-ink">{p.name}</span>
                          <span className="block font-mono text-[10.5px] text-accent">{p.empNo}</span>
                          {p.note && <span className="block text-[11px] text-ink-muted">{p.note}</span>}
                        </span>
                      </label>
                      {paid ? (
                        <span className="flex items-center gap-2 text-[11px] text-ink-muted"><Tag tone="ok">Confirmed</Tag>Reopen it first to change it</span>
                      ) : (
                        <>
                          {p.status === "DRAFT" && <Tag tone="warn">Replaces draft</Tag>}
                          <select value={roleOf(p)} disabled={busy} onChange={(e) => pay([p.id], e.target.value === "SUPERVISOR" ? "SUPERVISOR" : "STAFF")} aria-label={`Pay scale for ${p.name}`} className="h-9 rounded-md border border-border bg-surface px-2 text-[12px] text-ink focus:border-primary focus:outline-none">
                            {ROLES.map((role) => <option key={role} value={role}>{ROLE_LABEL[role]}</option>)}
                          </select>
                          <span className="w-20 text-right font-money text-[12.5px] font-semibold text-ink">{fmtSen(paidSen(amountFor(roleOf(p)), p.share))}</span>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </ResizableDrawer>
  );
}
