import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { authedFetch } from "../../vendor/scm/lib/authed-fetch";
import { fieldPhotoContext, uploadFieldPhoto } from "../../vendor/scm/lib/slip";
import { serverFieldPhotoRestore, useFieldPhotos } from "../../lib/fieldPhotos";
import { useUpdateMfgDeliveryOrderStatus } from "../../vendor/scm/lib/delivery-order-queries";
import { DO_SHIPPED_STATES, doHasArrived } from "../../vendor/shared/do-shipped-states";
import { DELIVERY_ISSUE_NOTE_MAX } from "../../vendor/scm/lib/delivery-issue-kinds";
import {
  deliveryIssueDraftError, invalidateDeliveryIssues, issueAwaitsOperation, reportDoDeliveryIssue, useDoDeliveryIssues,
} from "../../vendor/scm/lib/delivery-issue-queries";
import {
  activeProblemReasons, DEFAULT_PROBLEM_REASONS, invalidateDeliveryProblems, useDoProblemFlow, type ProblemReasonView,
} from "../../vendor/scm/lib/delivery-problem-queries";
import { fmtDate } from "@2990s/shared";
import { todayMyt } from "../../vendor/scm/lib/dates";
import { DateField } from "../../vendor/scm/components/DateField";
import { useConfirm } from "../../vendor/scm/components/ConfirmDialog";
import { writeFailed } from "../../vendor/scm/lib/mutation-error";
import { useDeliveredOn } from "../../vendor/scm/lib/use-delivered-on";
import { DeliveredOnField } from "../DeliveredOnField";
import { FieldPhotos } from "../FieldPhotos";
import type { DoPodFields } from "../../pages/scm-v2/DoProofOfDeliveryCard";


const MAX_PHOTOS = 20;
const DO_POD_MAX = 40;

export function DoPodUpload({ h }: { h: DoPodFields }) {
  const qc = useQueryClient();
  const status = (h.status ?? "").toUpperCase();
  const delivered = doHasArrived(status) || !!h.delivered_at;
  const onRoad = !delivered && (DO_SHIPPED_STATES as readonly string[]).includes(status);
  const had = h.pod_photo_keys?.length ?? (h.pod_r2_key ? 1 : 0);
  const context = fieldPhotoContext({ kind: "do", doId: h.id });
  const picked = useFieldPhotos({
    stampLabel: null,
    max: delivered ? Math.max(0, Math.min(MAX_PHOTOS, DO_POD_MAX - had)) : MAX_PHOTOS,
    upload: (file) => uploadFieldPhoto({ file, context }),
    restore: serverFieldPhotoRestore(context),
  });
  const deliver = useUpdateMfgDeliveryOrderStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problemOpen, setProblemOpen] = useState(false);
  const flowQ = useDoProblemFlow(onRoad ? h.id : null);
  const flow = onRoad && flowQ.data?.activeToday === true ? flowQ.data : null;
  const failReasons = flowQ.data?.reasons.length ? flowQ.data.reasons : DEFAULT_PROBLEM_REASONS;
  const on = useDeliveredOn(onRoad ? flowQ : null);
  const issuesQ = useDoDeliveryIssues(flow ? h.id : null);
  const awaitingOperation = flow !== null && (issuesQ.data ?? []).some(issueAwaitsOperation);

  if (!delivered && !onRoad) {
    return (
      <div className="mt-3 text-[12.5px] text-ink-muted">
        {status === "CANCELLED" ? "This delivery order is cancelled; it takes no POD." : "Confirm the delivery order first; its POD can be uploaded once it has shipped."}
      </div>
    );
  }

  const save = async () => {
    const gate = picked.gate("Choose at least one photo.");
    if (!gate.ok) { setError(gate.reason); return; }
    setBusy(true); setError(null);
    try {
      if (delivered) {
        await authedFetch(`/delivery-orders-mfg/${encodeURIComponent(h.id)}/pod-photos`, {
          method: "POST", body: JSON.stringify({ photoKeys: gate.keys }),
        });
      } else {
        await deliver.mutateAsync({ id: h.id, status: "DELIVERED", evidence: { podKey: gate.keys[0], podKeys: gate.keys, deliveredOn: on.send } });
      }
      picked.clear();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["mfg-delivery-order-detail", h.id] }),
        qc.invalidateQueries({ queryKey: ["fleet-do-pod", h.id] }),
        invalidateDeliveryProblems(qc),
      ]);
    } catch (e) {
      setError((e as Error).message || "Could not save. The photos are uploaded; try again.");
    } finally { setBusy(false); }
  };

  if (awaitingOperation) {
    return (
      <div className="mt-3 rounded-lg border border-border p-4 text-[12.5px] text-ink" data-testid="do-pod-awaiting-operation">
        A Problem is reported for this delivery, so it is not delivered yet. Operation decides what happens next on{" "}
        <Link to="/scm/driver-problems" className="font-semibold text-accent underline">Delivery Problems</Link>.
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-lg border border-border p-4" data-testid="do-pod-upload">
      <div className="mb-1 text-[12.5px] text-ink-muted">
        {delivered ? "Add more photos to this delivery order's POD" : "Upload the POD for the crew (marks the delivery order delivered)"}
      </div>
      {flow && (
        <div className="mb-1 text-[12px] text-ink-muted">
          Delivered needs at least 1 photo. If the delivery did not go through, press Problem: Operation decides what happens next.
        </div>
      )}
      {on.box && <div className="my-3"><DeliveredOnField on={on} disabled={busy} /></div>}
      <FieldPhotos api={picked} disabled={busy} title="Photos" />
      <button type="button" disabled={busy || !picked.photos.length || on.waiting || on.error !== null} onClick={save}
        className="mt-2 w-full rounded-md bg-accent py-2 text-[13px] font-semibold text-white disabled:opacity-50">
        {busy ? "Saving…" : delivered ? `Add ${picked.photos.length || ""} photo${picked.photos.length === 1 ? "" : "s"}`
          : on.box && on.day && on.day !== on.box.max ? `Mark delivered on ${fmtDate(on.day)} with these photos` : "Mark delivered with these photos"}
      </button>
      {error && <div className="mt-2 text-[12.5px] text-red-600 dark:text-red-300">{error}</div>}
      {onRoad && !problemOpen && (
        <button type="button" disabled={busy} onClick={() => setProblemOpen(true)}
          className="mt-2 w-full rounded-md border border-err py-2 text-[13px] font-semibold text-err disabled:opacity-50">
          {flow ? "Problem" : "Not delivered"}
        </button>
      )}
      {onRoad && problemOpen && (
        <OfficeProblemForm doRef={h.do_number ?? h.id} reasons={failReasons} toOperation={flow !== null} onClose={() => setProblemOpen(false)} />
      )}
    </div>
  );
}

/** The office records a stop that did not go through (a 3PL's East Malaysia
 *  or Singapore drop, a call from the crew): the driver's form, without
 *  photos. `toOperation`: the delivery to invoice flow runs, so it is the
 *  Problem Operation decides; else it is recorded as not delivered. */
export function OfficeProblemForm({ doRef, reasons, toOperation, onClose }: {
  doRef: string; reasons: readonly ProblemReasonView[]; toOperation: boolean; onClose: () => void;
}) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [kinds, setKinds] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [reattemptDate, setReattemptDate] = useState("");
  const choices = activeProblemReasons(reasons);
  const noteFor = choices.find((r) => r.needsNote && kinds.includes(r.code));
  const draft = { kinds, note, photos: [], reattemptDate };
  const draftError = deliveryIssueDraftError(draft, reasons);
  const send = useMutation({
    mutationFn: () => reportDoDeliveryIssue(doRef, draft, reasons),
    onSuccess: async () => {
      await Promise.all([invalidateDeliveryIssues(qc), invalidateDeliveryProblems(qc)]);
      onClose();
    },
    onError: writeFailed,
  });
  const submit = async () => {
    if (draftError) return;
    const ok = await confirm(toOperation ? {
      title: `Send ${doRef} to Operation?`,
      body: "This delivery is not counted as delivered. Operation decides what happens next.",
      confirmLabel: "Send to Operation",
    } : {
      title: `Record ${doRef} as not delivered?`,
      body: "The delivery order stays open for the next attempt.",
      confirmLabel: "Record not delivered",
    });
    if (ok) send.mutate();
  };
  return (
    <div className="mt-3 space-y-2 rounded-md border border-err/40 p-3" data-testid="do-pod-problem-form">
      <div className="text-[12.5px] font-semibold text-ink">What is wrong? (tick all that apply)</div>
      {choices.map((r) => (
        <label key={r.code} className="flex items-center gap-2 text-[13px] text-ink">
          <input type="checkbox" checked={kinds.includes(r.code)} disabled={send.isPending}
            onChange={() => setKinds((ks) => (ks.includes(r.code) ? ks.filter((k) => k !== r.code) : [...ks, r.code]))} />
          {r.label}
        </label>
      ))}
      <textarea value={note} rows={2} maxLength={DELIVERY_ISSUE_NOTE_MAX} disabled={send.isPending}
        onChange={(e) => setNote(e.target.value)}
        placeholder={noteFor ? `Describe the problem (required for ${noteFor.label})` : "Note (optional)"}
        className="w-full rounded-md border border-border p-2 text-[12.5px]" />
      <label className="flex items-center gap-2 text-[12.5px] text-ink">
        Re-attempt date (optional)
        <DateField aria-label="Re-attempt date" value={reattemptDate} min={todayMyt()} disabled={send.isPending} onChange={setReattemptDate} />
      </label>
      <div className="text-[12px] text-ink-muted">{toOperation ? "Operation decides what happens next." : "The delivery order stays open for the next attempt."}</div>
      {kinds.length > 0 && draftError && <div className="text-[12px] text-err">{draftError}</div>}
      <div className="flex gap-2">
        <button type="button" disabled={send.isPending} onClick={onClose}
          className="flex-1 rounded-md border border-border py-2 text-[13px] font-semibold text-ink">Back</button>
        <button type="button" disabled={send.isPending || draftError !== null} onClick={() => { void submit(); }}
          className="flex-1 rounded-md bg-err py-2 text-[13px] font-semibold text-white disabled:opacity-50">
          {send.isPending ? "Sending..." : toOperation ? "Send to Operation" : "Record not delivered"}
        </button>
      </div>
    </div>
  );
}
