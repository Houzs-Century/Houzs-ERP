
import { useMemo, useState } from "react";
import { FilePenLine, Trash2, RotateCcw } from "lucide-react";
import { fmtMoneySen } from "@2990s/shared";
import { ModalOverlay } from "./DocumentRelationshipMapModal";
import { Button } from "../Button";
import { useNotify } from "../../vendor/scm/components/NotifyDialog";
import { humanApiError } from "../../vendor/scm/lib/authed-fetch";
import {
  usePurchaseOrderDetail,
  type PoItemRow,
} from "../../vendor/scm/lib/suppliers-queries";
import {
  useCreatePoAmendment,
  type CreatePoAmendmentLine,
  type PoAmendmentHeaderChanges,
} from "../../vendor/scm/lib/po-amendment-queries";
import { DateField } from "../../vendor/scm/components/DateField";
import { raisedSoAmendmentsNotice } from "../../vendor/scm/lib/linked-docs-change";
import { parseMoneyToSen } from "../../lib/money";
import { useIdempotencyKey } from "../../lib/idempotency";

const centiToMyr = (centi: number | null | undefined): string =>
  centi == null ? "" : (Number(centi) / 100).toFixed(2);
const dateOnly = (iso: string | null | undefined): string =>
  iso ? String(iso).replace(/T.*$/, "") : "";

type LineDraft = {
  qty: string;
  unitPriceMyr: string;
  deliveryDate: string;
  removed: boolean;
};

const seedDraft = (l: PoItemRow): LineDraft => ({
  qty: String(l.qty ?? ""),
  unitPriceMyr: centiToMyr(l.unit_price_sen),
  deliveryDate: dateOnly(l.delivery_date),
  removed: false,
});

const plainError = (e: unknown): string => {
  const err = e as { status?: number; body?: string; message?: string };
  if (typeof err?.status === "number" && typeof err?.body === "string") {
    return humanApiError(err.status, err.body);
  }
  return err?.message ?? "Something went wrong. Please try again.";
};

export function PoAmendmentCreateModal({
  poId,
  poNumber,
  onClose,
  onCreated,
}: {
  poId: string;
  poNumber: string;
  onClose: () => void;
  onCreated?: (amendmentId: string) => void;
}) {
  const notify = useNotify();
  const detail = usePurchaseOrderDetail(poId);
  const create = useCreatePoAmendment();
  const idempotencyKey = useIdempotencyKey();

  const header = detail.data?.purchaseOrder ?? null;
  const items = useMemo<PoItemRow[]>(() => detail.data?.items ?? [], [detail.data]);

  const [drafts, setDrafts] = useState<Record<string, LineDraft>>({});
  const [expectedAt, setExpectedAt] = useState<string | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const seeded = useMemo(() => {
    if (!header) return false;
    return true;
  }, [header]);
  const draftOf = (l: PoItemRow): LineDraft => drafts[l.id] ?? seedDraft(l);
  const setDraft = (l: PoItemRow, patch: Partial<LineDraft>) =>
    setDrafts((prev) => ({ ...prev, [l.id]: { ...draftOf(l), ...patch } }));

  const effectiveExpectedAt = expectedAt ?? dateOnly(header?.expected_at);
  const effectiveNotes = notes ?? (header?.notes ?? "");

  const buildPayload = (): { lines: CreatePoAmendmentLine[]; headerChanges: PoAmendmentHeaderChanges; error: string | null } => {
    const lines: CreatePoAmendmentLine[] = [];
    for (const l of items) {
      const d = draftOf(l);
      const oldSnapshot = {
        item_code: l.item_code,
        material_name: l.material_name,
        qty: l.qty,
        unit_price_sen: l.unit_price_sen,
        delivery_date: dateOnly(l.delivery_date) || null,
      };
      if (d.removed) {
        lines.push({ purchaseOrderItemId: l.id, changeType: "REMOVE", oldSnapshot });
        continue;
      }
      const newQty = Number(d.qty);
      const parsedPrice = parseMoneyToSen(d.unitPriceMyr, `Unit cost on ${l.item_code}`);
      if (!parsedPrice.ok) return { lines: [], headerChanges: {}, error: parsedPrice.message };
      const newSen = parsedPrice.sen;
      const newDelivery = d.deliveryDate || null;
      const qtyChanged = Number.isFinite(newQty) && newQty !== Number(l.qty ?? 0);
      const priceChanged = newSen !== Number(l.unit_price_sen ?? 0);
      const deliveryChanged = (newDelivery ?? null) !== (dateOnly(l.delivery_date) || null);
      if (!qtyChanged && !priceChanged && !deliveryChanged) continue;
      const changeType = priceChanged && !qtyChanged && !deliveryChanged ? "PRICE"
        : deliveryChanged && !qtyChanged && !priceChanged ? "DELIVERY"
        : "QTY";
      lines.push({
        purchaseOrderItemId: l.id,
        changeType,
        newQty: qtyChanged ? newQty : undefined,
        newUnitPriceSen: priceChanged ? newSen : undefined,
        newDeliveryDate: deliveryChanged ? newDelivery : undefined,
        oldSnapshot,
      });
    }

    const headerChanges: PoAmendmentHeaderChanges = {};
    const origExpected = dateOnly(header?.expected_at) || null;
    if ((effectiveExpectedAt || null) !== origExpected) {
      headerChanges.expected_at = effectiveExpectedAt || null;
    }
    const origNotes = header?.notes ?? "";
    if (effectiveNotes.trim() !== origNotes.trim()) {
      headerChanges.notes = effectiveNotes.trim() || null;
    }
    return { lines, headerChanges, error: null };
  };

  const submit = async () => {
    const { lines, headerChanges, error } = buildPayload();
    if (error) {
      void notify({
        title: "Check the amounts",
        body: error,
        tone: "error",
      });
      return;
    }
    if (lines.length === 0 && Object.keys(headerChanges).length === 0) {
      notify({
        title: "Nothing to submit",
        body: "Change a quantity, a cost, a delivery date or the notes first — an amendment must request at least one change.",
        tone: "error",
      });
      return;
    }
    try {
      const res = await create.mutateAsync({
        poId,
        reason: reason.trim() || undefined,
        headerChanges: Object.keys(headerChanges).length > 0 ? headerChanges : undefined,
        lines,
        idempotencyKey,
      });
      const soNotice = raisedSoAmendmentsNotice(res.linkedSoAmendments);
      notify({ title: "Amendment raised", body: `${res.amendment.amendment_no ?? poNumber} is now awaiting approval.${soNotice ? ` ${soNotice}` : ""}` });
      onCreated?.(res.amendment.id);
      onClose();
    } catch (e) {
      notify({
        title: "Could not raise the amendment",
        body: `${plainError(e)} Pressing Submit again is safe: the same request cannot raise the amendment twice.`,
        tone: "error",
      });
    }
  };

  const inputCls =
    "w-full rounded-md border border-border bg-surface px-2 py-1 text-[12.5px] text-ink outline-none focus:border-primary/60";

  return (
    <ModalOverlay
      open
      onClose={onClose}
      title={`Raise amendment · ${poNumber}`}
      icon={<FilePenLine size={16} />}
      size="lg"
      footer={
        <>
          <div className="flex-1" />
          <Button variant="ghost" onClick={onClose} disabled={create.isPending}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={create.isPending || !seeded}>
            {create.isPending ? "Submitting…" : "Submit amendment request"}
          </Button>
        </>
      }
    >
      {detail.isPending ? (
        <div className="py-8 text-center text-[13px] text-ink-muted">Loading purchase order…</div>
      ) : detail.error || !header ? (
        <div className="py-8 text-center text-[13px] text-err">Couldn't load this purchase order.</div>
      ) : (
        <div className="space-y-4">
          <p className="text-[12px] text-ink-secondary">
            Change the lines below, then submit. An approver applies the change in place and the
            Purchase Order keeps a snapshot of its prior revision.
          </p>

          <div className="space-y-2">
            {items.map((l) => {
              const d = draftOf(l);
              return (
                <div
                  key={l.id}
                  className={`rounded-md border px-3 py-2.5 ${d.removed ? "border-err/40 bg-err/5" : "border-border"}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono text-[12.5px] font-semibold text-ink">{l.item_code}</div>
                      <div className="text-[11px] text-ink-secondary">{l.material_name}</div>
                      {Number(l.received_qty ?? 0) > 0 && (
                        <div className="mt-0.5 text-[10.5px] text-warn">
                          {l.received_qty} already received — a revised qty cannot drop below this.
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setDraft(l, { removed: !d.removed })}
                      className={`flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-semibold ${
                        d.removed
                          ? "border-border bg-surface text-ink-secondary hover:text-primary"
                          : "border-err/40 bg-err/5 text-err hover:bg-err/10"
                      }`}
                    >
                      {d.removed ? <><RotateCcw size={12} /> Keep</> : <><Trash2 size={12} /> Remove</>}
                    </button>
                  </div>
                  {!d.removed && (
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      <label className="block">
                        <span className="font-mono text-[9px] font-semibold uppercase tracking-brand text-ink-muted">Qty</span>
                        <input
                          type="number"
                          className={inputCls}
                          value={d.qty}
                          min={0}
                          onChange={(e) => setDraft(l, { qty: e.target.value })}
                        />
                      </label>
                      <label className="block">
                        <span className="font-mono text-[9px] font-semibold uppercase tracking-brand text-ink-muted">Unit cost (RM)</span>
                        <input
                          type="number"
                          className={inputCls}
                          value={d.unitPriceMyr}
                          min={0}
                          step="0.01"
                          onChange={(e) => setDraft(l, { unitPriceMyr: e.target.value })}
                        />
                      </label>
                      <label className="block">
                        <span className="font-mono text-[9px] font-semibold uppercase tracking-brand text-ink-muted">Delivery date</span>
                        <DateField fullWidth className={inputCls} value={d.deliveryDate} onChange={(iso) => setDraft(l, { deliveryDate: iso })}/>
                      </label>
                    </div>
                  )}
                </div>
              );
            })}
            {items.length === 0 && (
              <div className="text-[12px] text-ink-muted">This purchase order has no lines to amend.</div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 border-t border-border-subtle pt-3">
            <label className="block">
              <span className="font-mono text-[9px] font-semibold uppercase tracking-brand text-ink-muted">PO delivery date</span>
              <DateField fullWidth className={inputCls} value={effectiveExpectedAt} onChange={(iso) => setExpectedAt(iso)}/>
            </label>
            <label className="block">
              <span className="font-mono text-[9px] font-semibold uppercase tracking-brand text-ink-muted">Notes</span>
              <input
                type="text"
                className={inputCls}
                value={effectiveNotes}
                placeholder="Header notes"
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>
          </div>

          <label className="block">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Reason (optional)</span>
            <input
              type="text"
              className={`${inputCls} mt-1`}
              value={reason}
              placeholder="Why is this change needed?"
              onChange={(e) => setReason(e.target.value)}
            />
          </label>

          <div className="flex items-center justify-between border-t border-border-subtle pt-3 text-[12px]">
            <span className="text-ink-muted">Current PO total</span>
            <span className="font-money font-semibold text-ink">{fmtMoneySen(header.total_sen)}</span>
          </div>
        </div>
      )}
    </ModalOverlay>
  );
}

export default PoAmendmentCreateModal;
