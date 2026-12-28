import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, Clock, Pencil, Plus } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import { capability } from "../../auth/capabilities";
import { Button } from "../../components/Button";
import { Panel } from "../../components/Panel";
import { ListSkeleton } from "../../components/Skeleton";
import { useDialog } from "../../hooks/useDialog";
import { useToast } from "../../hooks/useToast";
import { getActiveCompanyId } from "../../lib/activeCompany";
import { TmsError } from "../../lib/tmsClient";
import { cn } from "../../lib/utils";
import { Chip } from "../scm-v2/fleet/ui";
import {
  ChangedMeanwhile, formOf, formProblems, getCompanySettings, getWarehouseSettings, readMinutes, sameForm, saveRetryMinutes, saveWarehouse,
  type CompanyCourierSettings, type FormProblems, type WarehouseCourierSettings, type WarehouseForm,
} from "./courierSettings";

const NOT_SET_UP_SHOWN = 5;
const FIELD = "w-full rounded-md border bg-surface px-3 text-[13px] outline-none focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:opacity-60";

const companyKey = () => ["courier-settings", "company", getActiveCompanyId()];
const warehousesKey = () => ["courier-settings", "warehouses", getActiveCompanyId()];

/** Settings > Courier (design v1a, owner 2026-12-28): the company's retry time, and each warehouse's sender and SPX delivery man. */
export function CourierTab() {
  const { user } = useAuth();
  const canEdit = capability(user, "scm.config.write");
  return (
    <div className="space-y-5">
      {!canEdit && (
        <div className="rounded-lg border border-primary/30 bg-primary-soft px-4 py-2.5 text-[12.5px] text-ink-secondary">
          <strong className="font-semibold text-primary">Read-only view.</strong> You can see these settings but not change them.
        </div>
      )}
      <CompanyCard canEdit={canEdit} />
      <WarehousesCard canEdit={canEdit} />
    </div>
  );
}

function Notice({ title, children, action }: { title: string; children: ReactNode; action: ReactNode }) {
  return (
    <div role="alert" className="flex flex-wrap items-start gap-2 rounded-lg border border-err/40 bg-err-bg px-4 py-2.5 text-[12.5px] leading-relaxed text-ink-secondary">
      <AlertTriangle size={14} className="mt-1 shrink-0 text-err" />
      <div className="min-w-0 flex-1 basis-56"><strong className="font-semibold text-ink">{title}</strong> {children}</div>
      {action}
    </div>
  );
}

const wordsOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong. Please try again.");

function LoadFailed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return <Notice title="Could not load." action={<Button variant="secondary" onClick={onRetry}>Try again</Button>}>{wordsOf(error)}</Notice>;
}

function SaveFailed({ error, onLoadLatest }: { error: unknown; onLoadLatest: () => void }) {
  const unsure = error instanceof TmsError && error.transient;
  return (
    <Notice
      title={unsure ? "Not confirmed." : "Not saved."}
      action={error instanceof ChangedMeanwhile ? <Button variant="secondary" onClick={onLoadLatest}>Load the new details</Button> : null}
    >
      {wordsOf(error)}
    </Notice>
  );
}

function CompanyCard({ canEdit }: { canEdit: boolean }) {
  const query = useQuery({ queryKey: companyKey(), queryFn: ({ signal }) => getCompanySettings(signal) });
  return (
    <section className="rounded-md border border-border bg-surface p-6 shadow-stone">
      <h2 className="mb-4 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-brand text-accent">
        <Clock size={12} /> Whole company
      </h2>
      {query.data ? <RetryTime saved={query.data} canEdit={canEdit} />
        : query.isError ? <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
          : <ListSkeleton rows={1} />}
    </section>
  );
}

function RetryTime({ saved, canEdit }: { saved: CompanyCourierSettings; canEdit: boolean }) {
  const toast = useToast();
  const client = useQueryClient();
  const [edit, setEdit] = useState<{ opened: CompanyCourierSettings; text: string } | null>(null);
  const show = (settings: CompanyCourierSettings) => {
    client.setQueryData(companyKey(), settings);
    setEdit(null);
  };
  const save = useMutation({
    mutationFn: ({ opened, minutes }: { opened: CompanyCourierSettings; minutes: number }) => saveRetryMinutes(opened, minutes),
    onSuccess: (settings) => {
      show(settings);
      toast.success("Courier settings saved");
    },
  });
  const text = edit?.text ?? String(saved.bookingRetryMinutes);
  const minutes = readMinutes(text);
  const changed = edit !== null && minutes !== edit.opened.bookingRetryMinutes;
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (edit && changed && minutes !== null && !save.isPending) save.mutate({ opened: edit.opened, minutes });
      }}
    >
      <label htmlFor="booking-retry-minutes" className="mb-1 block text-[11px] font-semibold text-ink-secondary">Keep trying a failed booking for</label>
      <div className="flex items-center gap-2">
        <input
          id="booking-retry-minutes" inputMode="numeric" value={text} disabled={!canEdit || save.isPending}
          aria-invalid={minutes === null} aria-describedby="booking-retry-help"
          onChange={(e) => {
            save.reset();
            setEdit({ opened: edit?.opened ?? saved, text: e.target.value });
          }}
          className={cn(FIELD, "h-9 !w-24 text-right", minutes === null ? "border-err" : "border-border")}
        />
        <span className="text-[13px] text-ink-secondary">minutes</span>
        {canEdit && <Button type="submit" className="ml-2" disabled={!changed || minutes === null || save.isPending}>{save.isPending ? "Saving..." : "Save"}</Button>}
      </div>
      <p id="booking-retry-help" className={cn("mt-1.5 text-[11px]", minutes === null ? "text-err" : "text-ink-muted")}>
        {minutes === null ? "Enter whole minutes, from 30 to 1440 (24 hours)."
          : "30 to 1440 minutes (24 hours). After this the parcel turns red, IT is told, and staff can book again."}
      </p>
      {save.isError && (
        <div className="mt-3">
          <SaveFailed error={save.error} onLoadLatest={() => {
            if (save.error instanceof ChangedMeanwhile) show(save.error.latest as CompanyCourierSettings);
            save.reset();
          }} />
        </div>
      )}
    </form>
  );
}

function WarehousesCard({ canEdit }: { canEdit: boolean }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: warehousesKey(), queryFn: ({ signal }) => getWarehouseSettings(signal) });
  const [editing, setEditing] = useState<WarehouseCourierSettings | null>(null);
  const [showAll, setShowAll] = useState(false);
  const warehouses = query.data ?? [];
  const ready = warehouses.filter((w) => w.sender !== null);
  const notReady = warehouses.filter((w) => w.sender === null);
  const hidden = showAll || ready.length === 0 ? 0 : Math.max(0, notReady.length - NOT_SET_UP_SHOWN);
  const rows = [...ready, ...notReady.slice(0, notReady.length - hidden)];
  const store = (saved: WarehouseCourierSettings) =>
    client.setQueryData<WarehouseCourierSettings[]>(warehousesKey(), (list) => list?.map((w) => (w.warehouseId === saved.warehouseId ? saved : w)));

  return (
    <section className="overflow-hidden rounded-lg border border-border bg-surface shadow-stone">
      <div className="flex items-center justify-between border-b border-border bg-surface-2 px-4 py-2.5">
        <h2 className="font-mono text-[10px] font-bold uppercase tracking-wider text-ink-muted">Warehouses</h2>
        {query.data && <span className="text-[11px] text-ink-muted">{ready.length} of {warehouses.length} set up</span>}
      </div>
      {!query.data ? (
        <div className="p-4">{query.isError ? <LoadFailed error={query.error} onRetry={() => void query.refetch()} /> : <ListSkeleton rows={4} />}</div>
      ) : warehouses.length === 0 ? (
        <p className="px-4 py-6 text-center text-[12.5px] text-ink-muted">This company has no active warehouse.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-[12.5px]">
            <thead>
              <tr className="border-b border-border text-left font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                <th className="px-4 py-2">Warehouse</th>
                <th className="px-4 py-2">Sender on the label</th>
                <th className="px-4 py-2">SPX delivery man</th>
                {canEdit && <th className="px-4 py-2" aria-label="Actions" />}
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => <WarehouseRow key={w.warehouseId} warehouse={w} onEdit={canEdit ? () => setEditing(w) : null} />)}
            </tbody>
          </table>
        </div>
      )}
      {hidden > 0 && (
        <button type="button" onClick={() => setShowAll(true)} className="flex min-h-[40px] w-full items-center gap-1.5 bg-surface-2 px-4 text-[12px] font-semibold text-primary">
          <ChevronDown size={13} /> Show {hidden} more not set up
        </button>
      )}
      {editing && <WarehouseDialog key={editing.warehouseId} warehouse={editing} onStored={store} onClose={() => setEditing(null)} />}
    </section>
  );
}

function WarehouseRow({ warehouse: { code, name, isActive, sender, deliveryMan }, onEdit }: { warehouse: WarehouseCourierSettings; onEdit: (() => void) | null }) {
  return (
    <tr className="border-b border-border-subtle align-top last:border-b-0">
      <td className="px-4 py-2.5">
        <div className="flex items-center gap-2 font-semibold text-ink">{code}{!isActive && <Chip tone="grey">Inactive</Chip>}</div>
        <div className="text-[11.5px] text-ink-muted">{name}</div>
      </td>
      <td className="px-4 py-2.5">
        {sender ? (
          <>
            <div className="text-ink">{sender.name} · {sender.phone}</div>
            <div className="text-[11.5px] text-ink-muted">{sender.address}, {sender.postcode}</div>
          </>
        ) : <Chip tone="grey">Not set up</Chip>}
      </td>
      <td className="px-4 py-2.5">
        {deliveryMan ? (
          <>
            <div className="text-ink">{deliveryMan.name}</div>
            <div className="text-[11.5px] text-ink-muted">{deliveryMan.phone}</div>
          </>
        ) : sender ? <Chip tone="amber">No phone yet</Chip> : <span className="text-ink-muted">-</span>}
      </td>
      {onEdit && (
        <td className="px-4 py-2 text-right">
          <Button variant="secondary" className="whitespace-nowrap" icon={sender ? <Pencil size={13} /> : <Plus size={13} />} onClick={onEdit} aria-label={`${sender ? "Edit" : "Set up"} ${code}`}>
            {sender ? "Edit" : "Set up"}
          </Button>
        </td>
      )}
    </tr>
  );
}

function WarehouseDialog({ warehouse, onStored, onClose }: { warehouse: WarehouseCourierSettings; onStored: (saved: WarehouseCourierSettings) => void; onClose: () => void }) {
  const toast = useToast();
  const dialog = useDialog();
  const [opened, setOpened] = useState(warehouse);
  const [form, setForm] = useState<WarehouseForm>(() => formOf(warehouse));
  const [checked, setChecked] = useState(false);
  const save = useMutation({
    mutationFn: () => saveWarehouse(opened, form),
    onSuccess: (saved) => {
      onStored(saved);
      toast.success(`${saved.code} saved`);
      onClose();
    },
  });
  const dirty = !sameForm(form, formOf(opened));
  const problems: FormProblems = checked ? formProblems(form) : {};
  const set = (field: keyof WarehouseForm) => (value: string) => {
    if (save.isError) save.reset();
    setForm((f) => ({ ...f, [field]: value }));
  };
  const input = (field: keyof WarehouseForm) => ({ id: `courier-${field}`, value: form[field], problem: problems[field] ?? null, disabled: save.isPending, onChange: set(field) });

  function submit() {
    setChecked(true);
    if (dirty && !save.isPending && Object.keys(formProblems(form)).length === 0) save.mutate();
  }

  function loadLatest() {
    if (!(save.error instanceof ChangedMeanwhile)) return;
    const latest = save.error.latest as WarehouseCourierSettings;
    onStored(latest);
    setOpened(latest);
    setForm(formOf(latest));
    save.reset();
  }

  async function close() {
    if (save.isPending) return;
    if (dirty && !(await dialog.confirm({ title: "Close without saving?", message: "Your changes to this warehouse will be lost.", confirmLabel: "Close without saving" }))) return;
    onClose();
  }

  return (
    <Panel
      open centered width={600} eyebrow="Warehouse" title={opened.code} subtitle={opened.name}
      dirty={dirty || save.isPending} onAttemptClose={() => void close()} onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={save.isPending} onClick={() => void close()}>Cancel</Button>
          <Button type="submit" form="courier-warehouse-form" disabled={!dirty || save.isPending}>{save.isPending ? "Saving..." : "Save"}</Button>
        </div>
      }
    >
      <form
        id="courier-warehouse-form" noValidate className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {save.isError && <SaveFailed error={save.error} onLoadLatest={loadLatest} />}
        <fieldset className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
          <legend className="mb-3 text-[12px] font-semibold text-ink">Sender on the label</legend>
          <Field label="Name" maxLength={64} {...input("senderName")} />
          <Field label="Phone" type="tel" maxLength={30} {...input("senderPhone")} />
          <Field label="Address" multiline maxLength={256} {...input("senderAddress")} />
          <Field label="Postcode" inputMode="numeric" maxLength={5} {...input("senderPostcode")} />
        </fieldset>
        <fieldset className="grid gap-x-4 gap-y-3 border-t border-border-subtle pt-4 sm:grid-cols-2">
          <legend className="float-left mb-3 w-full text-[12px] font-semibold text-ink sm:col-span-2">SPX delivery man <span className="font-normal text-ink-muted">(optional)</span></legend>
          <Field label="Name" maxLength={64} {...input("deliveryManName")} />
          <Field label="Phone" type="tel" maxLength={30} {...input("deliveryManPhone")} />
        </fieldset>
      </form>
    </Panel>
  );
}

function Field({ id, label, value, problem, disabled, onChange, maxLength, multiline = false, type = "text", inputMode }: {
  id: string; label: string; value: string; problem: string | null; disabled: boolean; onChange: (value: string) => void;
  maxLength: number; multiline?: boolean; type?: "text" | "tel"; inputMode?: "numeric";
}) {
  const shared = {
    id, value, disabled, maxLength, "aria-invalid": problem !== null, "aria-describedby": problem ? `${id}-problem` : undefined,
    className: cn(FIELD, multiline ? "resize-y py-2" : "h-9", problem ? "border-err" : "border-border"),
  };
  return (
    <div className={cn(multiline && "sm:col-span-2")}>
      <label htmlFor={id} className="mb-1 block text-[11px] font-semibold text-ink-secondary">{label}</label>
      {multiline ? <textarea rows={2} {...shared} onChange={(e) => onChange(e.target.value)} />
        : <input type={type} inputMode={inputMode} {...shared} onChange={(e) => onChange(e.target.value)} />}
      {problem && <p id={`${id}-problem`} className="mt-1 text-[11px] text-err">{problem}</p>}
    </div>
  );
}
