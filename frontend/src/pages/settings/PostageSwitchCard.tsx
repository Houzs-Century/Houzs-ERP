import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fmtDateTime } from "@2990s/shared";
import { useAuth } from "../../auth/AuthContext";
import { Button } from "../../components/Button";
import { Panel } from "../../components/Panel";
import { useToast } from "../../hooks/useToast";
import { authedFetch } from "../../vendor/scm/lib/authed-fetch";
import { Toggle } from "../AiConnectorAlerts";
import { Chip } from "../scm-v2/fleet/ui";
import { getWarehouseSettings } from "./courierSettings";
import { LoadFailed, Notice, warehousesKey, wordsOf } from "./courierShared";

interface PostageSwitch { on: boolean; changedBy: string | null; changedAt: string | null }
interface StillOpen { draftDos: number; lockedSos: number; parcels: number }

const PATH = "/postage-switch";
const SWITCH_KEY = ["postage-switch"];
const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const lastChange = ({ on, changedBy, changedAt }: PostageSwitch) =>
  changedAt ? `Turned ${on ? "on" : "off"} by ${changedBy ?? "unknown"}, ${fmtDateTime(changedAt)}` : "Never turned on";

/** Settings > Courier: one switch that shows or hides postage by SPX for everyone (design v1, owner 2026-12-30). */
export function PostageSwitchCard() {
  const query = useQuery({ queryKey: SWITCH_KEY, queryFn: () => authedFetch<PostageSwitch>(PATH) });
  const [asking, setAsking] = useState(false);
  const now = query.data;
  if (query.isError && !now) return <LoadFailed error={query.error} onRetry={() => void query.refetch()} />;
  return (
    <section className="rounded-md border border-border bg-surface p-6 shadow-stone" aria-label="Postage by SPX">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-[14px] font-semibold text-ink">
            Postage by SPX {now && <Chip tone={now.on ? "green" : "grey"}>{now.on ? "On" : "Off"}</Chip>}
          </h2>
          {now && (
            <p className="mt-1 text-[12.5px] text-ink-muted">
              {now.on ? "Everyone with permission sees the postage screens." : "The postage screens are hidden for everyone. You can still set up the warehouses below."} One switch for both companies.
            </p>
          )}
        </div>
        {now && <Toggle on={now.on} label="Postage by SPX" disabled={false} onClick={() => setAsking(true)} />}
      </div>
      <p className="mt-3 border-t border-border-subtle pt-2.5 text-[12px] text-ink-muted">{now ? lastChange(now) : "Loading..."}</p>
      {asking && now && <SwitchDialog turnOn={!now.on} onClose={() => setAsking(false)} />}
    </section>
  );
}

function SwitchDialog({ turnOn, onClose }: { turnOn: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { reload } = useAuth();
  const toast = useToast();
  const open = useQuery({ queryKey: [...SWITCH_KEY, "still-open"], queryFn: () => authedFetch<StillOpen>(`${PATH}/still-open`), enabled: !turnOn, gcTime: 0, staleTime: 0 });
  const save = useMutation({
    mutationFn: () => authedFetch<PostageSwitch>(PATH, { method: "PUT", body: JSON.stringify({ on: turnOn }) }),
    onSuccess: async (saved) => {
      queryClient.setQueryData(SWITCH_KEY, saved);
      toast.success(`Postage by SPX is ${saved.on ? "on" : "off"}`);
      onClose();
      await reload();
    },
  });
  const ready = turnOn || open.isSuccess;
  const close = () => { if (!save.isPending) onClose(); };
  return (
    <Panel
      open centered width={480} eyebrow="Courier" title={`Turn ${turnOn ? "on" : "off"} postage by SPX?`} dirty={save.isPending} onAttemptClose={close} onClose={close}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={save.isPending} onClick={close}>Cancel</Button>
          <Button variant={turnOn ? "primary" : "danger"} disabled={!ready || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving..." : turnOn ? "Turn on" : "Turn off"}</Button>
        </div>
      }
    >
      <div className="space-y-3 text-[13px] text-ink">
        {save.isError && <Notice title="Not saved." action={null}>{wordsOf(save.error)}</Notice>}
        <p>
          {turnOn ? "Everyone with permission sees the postage screens from now on, in both companies." : "The postage screens are hidden for everyone, in both companies. Nothing is deleted."}
        </p>
        {turnOn ? <Senders /> : open.isError ? <LoadFailed error={open.error} onRetry={() => void open.refetch()} /> : <Left counts={open.data ?? null} />}
      </div>
    </Panel>
  );
}

const Box = ({ children }: { children: ReactNode }) => <div className="rounded-md bg-surface-dim px-3.5 py-2.5 leading-relaxed">{children}</div>;

function Senders() {
  const { data, isError } = useQuery({ queryKey: warehousesKey(), queryFn: ({ signal }) => getWarehouseSettings(signal) });
  if (isError) return <Box>The warehouses could not be checked. SPX orders cannot be created from a warehouse without a sender.</Box>;
  if (!data) return <Box>Checking the warehouses...</Box>;
  const set = data.filter((w) => w.sender).length;
  const rest = data.length - set;
  return (
    <Box>
      Warehouses with a sender in this company: <strong>{set} of {data.length}</strong>
      {rest > 0 && <div>SPX orders cannot be created from {set === 0 ? "any of them" : `the other ${rest}`}.</div>}
    </Box>
  );
}

function Left({ counts }: { counts: StillOpen | null }) {
  if (!counts) return <Box>Counting what is still open...</Box>;
  const { draftDos, lockedSos, parcels } = counts;
  return (
    <>
      <Box>
        <strong>Still open now</strong>
        <div>{counted(draftDos, "postage DO", "postage DOs")} in draft</div>
        <div>{counted(lockedSos, "SO", "SOs")} with stock locked for postage</div>
        <div>{counted(parcels, "parcel", "parcels")} with SPX</div>
      </Box>
      {parcels > 0 && (
        <p className="font-semibold text-warning-text">
          {parcels === 1 ? "The parcel still goes" : `The ${parcels} parcels still go`} to the customer and {parcels === 1 ? "its" : "their"} status still updates, but staff cannot see or change {parcels === 1 ? "it" : "them"} until you turn this on again.
        </p>
      )}
    </>
  );
}
