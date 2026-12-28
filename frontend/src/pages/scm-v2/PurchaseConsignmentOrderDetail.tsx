// ----------------------------------------------------------------------------
// PurchaseConsignmentOrderDetail — full-page route at /scm/purchase-consignment-orders/:id.
//
// Faithful clone of PurchaseOrderDetail.tsx: a draft-style View → Edit →
// Save/Back machine. It reuses the SAME shared components UNCHANGED —
// MoneyInput, the supplier picker + supplier / warehouse data hooks — and (T12)
// the SAME rich line editor as Create via the shared PcLineCard.
//
// T12 (owner 2026-06-19) — Edit mode now drives one PcLineCard per line, the SAME
// rich editor as Create (mirrors PurchaseOrderDetail). PCO is the free-entry head
// of the consignment family, so Edit gets a "+ add item" too. The single top Save
// diffs each draft and add/update/deletes via the pc-order item hooks. PcLineCard
// wraps the shared PcVariantEditor (never PoLineCard — that's reserved for PO/PI).
//
// Dropped from the PO clone (per scope): the "From Sales Order" picker, the
// per-line "Received (GRN)" breakdown column (consignment receiving lives on
// the parallel Purchase Consignment Receive flow), Print PDF + Relationship Map
// stay (vendored). Receive Goods / Raise Return point at the parallel
// consignment receive / return New pages.
//
// HOUZS mig-0181 caveat: Houzs's consignment schema lacks the
// supplier_delivery_date_2/3/4 columns. PcLineCard's per-line "Supplier Date
// 2/3/4" inputs ride the draft only (display-only, harmless). At the PAGE level
// we do NOT read or send those columns — no header 0181 fields, no
// effectiveDelivery "revised" display; Expected Delivery is plain expected_at.
// ----------------------------------------------------------------------------

import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { DataTable } from '../../components/DataTable';
import { DATA_TABLE_LAYOUT_FAMILIES } from '../../components/dataTableLayoutFamilies';
import { itemColumn, remarkColumn, qtyColumn, moneyColumn, customColumn, textColumn } from './consignment-line-columns';
import { scmListReturnTo } from '../../lib/scmListReturn';
import { useSetBreadcrumbs } from '../../hooks/useBreadcrumbs';
import { DocumentHistoryDrawer } from './DocumentHistoryDrawer';
import {
  ArrowLeft, Copy, Pencil, Plus, Printer, Save, Ban, ChevronDown, History, Mail,
} from 'lucide-react';
import { warehouseDeliverTo } from '../../vendor/scm/lib/warehouse-deliver-to';
import { usePcoSendToSupplier, PCO_SENDABLE_STATUSES } from './usePcoSendToSupplier';
import { Button } from '@2990s/design-system';
import { formatPhone } from '@2990s/shared/phone';
import { buildVariantSummary, fmtDateOrDash, fmtMoneySen } from '@2990s/shared';
import {
  usePurchaseConsignmentOrderDetail,
  useUpdatePurchaseConsignmentOrderHeader,
  useAddPurchaseConsignmentOrderItem,
  useUpdatePurchaseConsignmentOrderItem,
  useDeletePurchaseConsignmentOrderItem,
  useCancelPurchaseConsignmentOrder,
} from '../../vendor/scm/lib/purchase-consignment-order-queries';
import {
  useSuppliers,
  useSupplierDetail,
  type BindingRow,
  type PoItemRow,
  type SupplierRow,
} from '../../vendor/scm/lib/suppliers-queries';
import { useMfgProducts, useMaintenanceConfig } from '../../vendor/scm/lib/mfg-products-queries';
import { withMasterPickerPools } from '../../vendor/scm/lib/picker-maint';
import { useFabricTrackingsLite } from '../../vendor/scm/lib/fabric-queries';
import { useWarehouses } from '../../vendor/scm/lib/inventory-queries';
import {
  computeMfgPoUnitCost,
  type MfgFabricTier,
  type PoPriceMatrix,
} from '@2990s/shared/mfg-pricing';
import { PcLineCard, emptyPcLine, type PcLineDraft } from '../../vendor/scm/components/PcLineCard';
import { useConfirm, usePrompt } from '../../vendor/scm/components/ConfirmDialog';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { SkeletonDetailPage } from '../../vendor/scm/components/Skeleton';
import { ConsignmentRelationshipMapButton } from '../../components/scm-v2/ConsignmentRelationshipMap';
import { StatusPill } from '../../vendor/scm/components/StatusPill';
import { sortByText } from '../../vendor/scm/lib/sort-options';
import styles from './SalesOrderDetail.module.css';
import { ConsignmentSoldSection } from './ConsignmentSoldSection';
import { DetailLoadFailure } from './DetailLoadFailure';
import { PageHeader } from '../../components/Layout';
import { PrintPreviewModal, usePrintPreview } from '../../components/scm-v2/PrintPreviewModal';
import type { PdfAction } from '../../vendor/scm/lib/pdf-common';
import { computeTotalHeight, isTotalHeightCategory, isTotalHeightPart } from '../../vendor/shared/total-height';
import { DateField } from "../../vendor/scm/components/DateField";
import { supplierEmailList } from "../../vendor/shared/supplier-emails";

const ICON = { size: 16, strokeWidth: 1.75 } as const;

const fmtRm = (centi: number | null | undefined, currency = 'MYR'): string => {
  const v = centi ?? 0;
  return fmtMoneySen(v, currency);
};

type HeaderDraft = {
  supplierId: string;
  poDate: string;
  expectedAt: string;
  currency: string;
  notes: string;
  purchaseLocationId: string;
};

type EditLine = PcLineDraft & { itemId?: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const headerSnapshot = (p: any): HeaderDraft => ({
  supplierId:            p.supplier_id ?? '',
  poDate:                p.po_date ?? '',
  expectedAt:            p.expected_at ?? '',
  currency:              p.currency ?? 'MYR',
  notes:                 p.notes ?? '',
  purchaseLocationId:    p.purchase_location_id ?? '',
});

const draftFromItem = (it: PoItemRow): EditLine => ({
  rid:            `i${it.id}`,
  itemId:         it.id,
  bindingId:      it.binding_id ?? undefined,
  materialKind:   it.material_kind,
  itemCode:   it.item_code,
  materialName:   it.material_name,
  supplierSku:    it.supplier_sku ?? undefined,
  qty:            it.qty,
  unitPriceSen: it.unit_price_sen,
  discountSen:  it.discount_sen ?? 0,
  deliveryDate:   it.delivery_date ?? undefined,
  warehouseId:    it.warehouse_id ?? undefined,
  category:       it.item_group ?? undefined,
  variants:       (it.variants as Record<string, unknown> | null) ?? {},
  notes:          it.notes ?? '',
  priceTouched:   true,
});

export const PurchaseConsignmentOrderDetail = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const detail = usePurchaseConsignmentOrderDetail(id ?? null);
  const updateHeader = useUpdatePurchaseConsignmentOrderHeader();
  const cancel = useCancelPurchaseConsignmentOrder();
  const addItem = useAddPurchaseConsignmentOrderItem();
  const updateItem = useUpdatePurchaseConsignmentOrderItem();
  const deleteItem = useDeletePurchaseConsignmentOrderItem();
  const askPrompt = usePrompt();
  const askConfirm = useConfirm();
  const notify = useNotify();

  const po = detail.data?.purchaseOrder ?? null;
  const pcNo = (po as { pc_number?: string } | null)?.pc_number ?? po?.po_number ?? '';
  const items = useMemo(() => detail.data?.items ?? [], [detail.data?.items]);

  const poSupplierId = po?.supplier_id ?? '';
  const supplierDetailQ = useSupplierDetail(poSupplierId || null);
  const bindings = useMemo(() => supplierDetailQ.data?.bindings ?? [], [supplierDetailQ.data?.bindings]);
  const allSkusQ = useMfgProducts();
  const allSkus = useMemo(() => allSkusQ.data ?? [], [allSkusQ.data]);
  const warehousesQ = useWarehouses();
  const warehousesForLines = warehousesQ.data ?? [];
  const supplierMaintQ = useMaintenanceConfig(
    poSupplierId ? `supplier:${poSupplierId}` : '',
    { enabled: Boolean(poSupplierId) },
  );
  const masterMaintQ = useMaintenanceConfig('master');
  const maint = supplierMaintQ.data?.data ?? masterMaintQ.data?.data ?? null;
  const pickerMaint = useMemo(
    () => withMasterPickerPools(maint, masterMaintQ.data?.data ?? null),
    [maint, masterMaintQ.data?.data],
  );
  const fabrics = useFabricTrackingsLite().data ?? [];

  const categoryForCode = (code: string): string | undefined =>
    allSkus.find((p) => p.code === code)?.category.toLowerCase();

  const [searchParams] = useSearchParams();
  const [isEditing, setIsEditing] = useState(() => searchParams.get('edit') === '1');

  const [headerDraft, setHeaderDraft] = useState<HeaderDraft | null>(null);
  const [editLines, setEditLines] = useState<EditLine[]>([]);
  const [savingDraft, setSavingDraft] = useState(false);

  const hasChildren = Boolean(po?.has_children);
  const editableStatus = po ? (po.status === 'SUBMITTED' || po.status === 'PARTIALLY_RECEIVED') : false;
  /* Owner 2026-08-20 (§8 GAP-1) — a PC Receive no longer freezes the whole header.
     hardLocked (non-editable status) gates the Edit button + own-stage fields;
     lockedDueToChildren (a live PC Receive) freezes only supplier / currency /
     purchase location + the LINES. `isLocked` (= hard OR children) still gates
     lines + inherited fields. */
  const hardLocked = po ? !editableStatus : true;
  const isLocked = po ? (!editableStatus || hasChildren) : true;
  const lockedDueToChildren = po ? (editableStatus && hasChildren) : false;

  useEffect(() => {
    if (hardLocked && isEditing) {
      setIsEditing(false);
      setHeaderDraft(null);
      setEditLines([]);
    }
  }, [hardLocked, isEditing]);

  useEffect(() => {
    if (!isEditing) { setEditLines([]); return; }
    setEditLines(items.map(draftFromItem));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditing, items]);

  const fabricTierForLine = (line: EditLine): MfgFabricTier | null => {
    const code = String(line.variants.fabricCode ?? '');
    if (!code) return null;
    const f = fabrics.find((x) => x.fabric_code === code);
    if (!f) return null;
    const cat = line.category?.toLowerCase();
    if (cat === 'sofa')     return f.sofa_price_tier ?? f.price_tier ?? null;
    if (cat === 'bedframe') return f.bedframe_price_tier ?? f.price_tier ?? null;
    return null;
  };
  const recomputeLineCost = (line: EditLine): number => {
    const binding = line.bindingId
      ? bindings.find((b) => b.id === line.bindingId)
      : bindings.find((b) => b.item_code === line.itemCode);
    if (!binding) return line.unitPriceSen;
    const category = (line.category?.toUpperCase() ?? '') as
      'BEDFRAME' | 'SOFA' | 'MATTRESS' | 'ACCESSORY' | 'SERVICE' | '';
    if (!category) return binding.unit_price_sen;
    const v = line.variants;
    const specials = Array.isArray(v.specials) ? (v.specials as string[]) : [];
    const breakdown = computeMfgPoUnitCost(
      {
        category,
        priceMatrix:    (binding.price_matrix ?? null) as PoPriceMatrix,
        unitPriceSen: binding.unit_price_sen,
        fabricTier:     fabricTierForLine(line),
        seatSize:       category === 'SOFA' ? (v.seatHeight as string | undefined) ?? null : null,
        divanHeight:    (v.divanHeight as string | undefined) ?? null,
        legHeight:      category === 'BEDFRAME' ? (v.legHeight as string | undefined) ?? null : null,
        sofaLegHeight:  category === 'SOFA' ? (v.legHeight as string | undefined) ?? null : null,
        totalHeight:    (v.totalHeight as string | undefined) ?? null,
        specials,
      },
      maint,
    );
    return breakdown.unitPriceSen;
  };

  useEffect(() => {
    if (!isEditing) return;
    setEditLines((prev) => {
      let changed = false;
      const next = prev.map((l) => {
        if (l.priceTouched) return l;
        const cost = recomputeLineCost(l);
        if (cost === l.unitPriceSen) return l;
        changed = true;
        return { ...l, unitPriceSen: cost };
      });
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditing, bindings, fabrics, maint, editLines]);

  const deliverPrintPdf = (action: PdfAction) => {
    if (!po) return;
    const deliverTo = warehouseDeliverTo(warehousesForLines.find((w) => w.id === po.purchase_location_id));
    const pdfHeader = { ...po, po_number: pcNo, ...deliverTo };
    return import('../../vendor/scm/lib/purchase-order-pdf')
      .then(({ generatePurchaseOrderPdf }) =>
        generatePurchaseOrderPdf(pdfHeader as never, items as never, { docTitle: 'PURCHASE CONSIGNMENT ORDER', purchaseLocation: deliverTo.purchase_location_name, action }))
      .catch((e) => notify({ title: 'PDF generation failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' }));
  };
  const print = usePrintPreview(deliverPrintPdf);
  const emailSupplier = usePcoSendToSupplier(
    po, pcNo, items,
    warehouseDeliverTo(warehousesForLines.find((w) => w.id === po?.purchase_location_id)),
  );

  const [historyOpen, setHistoryOpen] = useState(false);
  useSetBreadcrumbs([
    { label: 'PC Orders', to: scmListReturnTo('/scm/purchase-consignment-orders') },
    { label: pcNo || id || '' },
  ]);

  if (detail.isPending) {
    return <SkeletonDetailPage />;
  }
  if (detail.isError || !po) {
    return (
      <div className="space-y-4">
        <Link to={scmListReturnTo('/scm/purchase-consignment-orders')} className={styles.backBtn}>
          <ArrowLeft {...ICON} />
          <span>Back</span>
        </Link>
        <DetailLoadFailure noun="Purchase consignment order" error={detail.isError ? detail.error : null} onRetry={() => void detail.refetch()} retrying={detail.isFetching} />
      </div>
    );
  }

  const visibleItems = items;

  const renderReceived = (it: PoItemRow) => {
    const row = it as unknown as {
      qty?: number;
      received_qty?: number;
      receipts?: Array<{ receiveNumber: string; qty: number; status: string }>;
    };
    const receipts = row.receipts ?? [];
    if (receipts.length === 0) return <span className={styles.muted}>—</span>;
    const remaining = Math.max(0, (it.qty ?? 0) - (row.received_qty ?? 0));
    return (
      <div>
        {receipts.map((r, ri) => (
          <div key={ri} style={{ fontWeight: 600, whiteSpace: 'nowrap', fontSize: 'var(--fs-12)' }}>
            {r.receiveNumber} <span className={styles.muted} style={{ fontWeight: 400 }}>×{r.qty}</span>
          </div>
        ))}
        <div style={{
          fontSize: 'var(--fs-11)', marginTop: 1,
          color: remaining > 0 ? 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))' : 'var(--c-secondary-a, #2F5D4F)',
        }}>
          {remaining > 0 ? `Balance ${remaining}` : 'Fully received'}
        </div>
      </div>
    );
  };

  const itemsSubtotal = isEditing
    ? editLines.reduce((s, d) => s + Math.max(0, d.qty * d.unitPriceSen - (d.discountSen ?? 0)), 0)
    : visibleItems.reduce((s, it) => s + (it.line_total_sen ?? 0), 0);
  const grandTotal = itemsSubtotal + (po.tax_sen ?? 0);

  const headerView = headerDraft ?? headerSnapshot(po);

  const setHeaderField = (k: keyof HeaderDraft, v: string) => {
    setHeaderDraft((h) => ({ ...(h ?? headerSnapshot(po)), [k]: v }));
    /* When a PC Receive exists the LINES are locked, so a header date edit must
       NOT fan down into the line drafts — that would dirty a locked line and Save
       would 409 on the line PATCH (owner 2026-08-20, §8 GAP-1). */
    if (lockedDueToChildren) return;
    if (k === 'expectedAt') {
      setEditLines((prev) => prev.map((d) => ({ ...d, deliveryDate: v || undefined })));
    }
  };

  const patchLine = (rid: string, patch: Partial<EditLine>) =>
    setEditLines((prev) => prev.map((l) => (l.rid === rid ? { ...l, ...patch } : l)));

  const pickBinding = (rid: string, b: BindingRow) =>
    patchLine(rid, {
      bindingId:      b.id,
      materialKind:   b.material_kind,
      itemCode:   b.item_code,
      materialName:   b.material_name,
      supplierSku:    b.supplier_sku,
      unitPriceSen: b.unit_price_sen,
      category:       categoryForCode(b.item_code),
      priceTouched:   false,
    });

  const setVariant = (rid: string, k: string, v: unknown) =>
    setEditLines((prev) => prev.map((l) => {
      if (l.rid !== rid) return l;
      const variants: Record<string, unknown> = { ...l.variants, [k]: v };
      if (isTotalHeightCategory(l.category) && isTotalHeightPart(k)) {
        variants.totalHeight = computeTotalHeight(l.category, variants);
      }
      return { ...l, variants, priceTouched: false };
    }));

  const startAddLine = () =>
    setEditLines((prev) => [...prev, {
      ...emptyPcLine(),
      warehouseId:  po.purchase_location_id ?? undefined,
      deliveryDate: headerView.expectedAt || undefined,
    }]);

  const removeLine = async (rid: string) => {
    const l = editLines.find((x) => x.rid === rid);
    if (!l) return;
    if (!l.itemId) { setEditLines((prev) => prev.filter((x) => x.rid !== rid)); return; }
    if (await askConfirm({
      title: 'Remove this line?',
      body: 'The line is removed from this consignment order.',
      confirmLabel: 'Remove',
      danger: true,
    })) {
      deleteItem.mutate(
        { poId: po.id, itemId: l.itemId },
        { onSuccess: () => setEditLines((prev) => prev.filter((x) => x.rid !== rid)) },
      );
    }
  };

  const enterEdit = () => {
    setHeaderDraft(null);
    setEditLines(items.map(draftFromItem));
    setIsEditing(true);
  };

  const handleSave = async () => {
    if (savingDraft) return;
    const blankLine = editLines.find((d) => !d.itemCode.trim());
    if (blankLine) {
      notify({ title: 'Every line needs a product', body: 'Pick a product for each line, or remove the empty one before saving.', tone: 'error' });
      return;
    }
    setSavingDraft(true);
    try {
      if (headerDraft) {
        await updateHeader.mutateAsync({ id: po.id, ...(headerDraft as Record<string, unknown>) });
      }
      const byId = new Map(items.map((it) => [it.id, it]));
      for (const d of editLines) {
        if (!d.itemId) {
          await addItem.mutateAsync({
            poId: po.id,
            materialKind:   d.materialKind,
            itemCode:   d.itemCode,
            materialName:   d.materialName || d.itemCode,
            supplierSku:    d.supplierSku,
            qty:            d.qty,
            unitPriceSen: d.unitPriceSen,
            bindingId:      d.bindingId,
            discountSen:  d.discountSen,
            deliveryDate:   d.deliveryDate || undefined,
            warehouseId:    d.warehouseId  || undefined,
            itemGroup:      d.category,
            variants:       Object.keys(d.variants).length ? d.variants : undefined,
            notes:          d.notes || undefined,
          });
          continue;
        }
        const it = byId.get(d.itemId);
        if (!it) continue;
        const changed =
          d.itemCode !== it.item_code ||
          (d.materialName || d.itemCode) !== it.material_name ||
          (d.supplierSku ?? '') !== (it.supplier_sku ?? '') ||
          (d.category ?? '') !== (it.item_group ?? '') ||
          d.qty !== it.qty ||
          d.unitPriceSen !== it.unit_price_sen ||
          (d.discountSen ?? 0) !== (it.discount_sen ?? 0) ||
          (d.deliveryDate ?? null) !== (it.delivery_date ?? null) ||
          (d.warehouseId ?? null) !== (it.warehouse_id ?? null) ||
          (d.notes ?? '') !== (it.notes ?? '') ||
          JSON.stringify(d.variants ?? {}) !== JSON.stringify((it.variants as Record<string, unknown> | null) ?? {});
        if (!changed) continue;
        await updateItem.mutateAsync({
          poId: po.id, itemId: d.itemId,
          itemCode:   d.itemCode,
          materialName:   d.materialName || d.itemCode,
          supplierSku:    d.supplierSku,
          qty:            d.qty,
          unitPriceSen: d.unitPriceSen,
          discountSen:  d.discountSen ?? 0,
          deliveryDate:   d.deliveryDate ?? null,
          warehouseId:    d.warehouseId ?? null,
          itemGroup:      d.category,
          variants:       d.variants ?? {},
          notes:          d.notes ?? '',
        });
      }
      setIsEditing(false);
      setHeaderDraft(null);
      setEditLines([]);
    } catch (e) {
      notify({ title: 'Save failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
    } finally {
      setSavingDraft(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader back={scmListReturnTo('/scm/purchase-consignment-orders')}
        eyebrow="Procurement"
        title={`${pcNo} — ${po.supplier?.name ?? po.supplier?.code ?? '—'}`}
        actions={
          <div className={styles.actions}>
            <div className={styles.totalRail}>
              <span className={styles.totalRailLabel}>Total</span>
              <span className={styles.totalRailValue}>{fmtRm(grandTotal, po.currency)}</span>
            </div>
            <StatusPill docType="po" status={po.status} />
            <ConsignmentRelationshipMapButton type="pco" id={po.id} docLabel={pcNo} />
            <Button variant="ghost" size="md" onClick={() => setHistoryOpen(true)}>
              <History {...ICON} /><span>History</span>
            </Button>
            {historyOpen && (
              <DocumentHistoryDrawer doc="PC_ORDER" id={String(po.id)}
                label={pcNo} onClose={() => setHistoryOpen(false)} />
            )}
            <Button variant="ghost" size="md"
              onClick={() => navigate(`/scm/purchase-consignment-orders/new?copyFrom=${po.id}`)}>
              <Copy {...ICON} /><span>Copy as new</span>
            </Button>
            <Button variant="ghost" size="md" onClick={print.openPreview}>
              <Printer {...ICON} /><span>Print PDF</span>
            </Button>
            <PrintPreviewModal
              open={print.open}
              onClose={print.close}
              docTitle="Purchase Consignment Order"
              docNo={pcNo}
              rows={[
                { label: 'Supplier', value: po.supplier?.name ?? po.supplier?.code ?? '—' },
                { label: 'Order date', value: po.po_date ? fmtDateOrDash(po.po_date) : '—' },
                { label: 'Items', value: `${items.length} line${items.length === 1 ? '' : 's'}` },
                { label: 'Goods value', value: fmtRm(grandTotal, po.currency) },
              ]}
              {...print.handlers}
            />
            {PCO_SENDABLE_STATUSES.has(po.status) && (
              <Button variant="ghost" size="md" onClick={() => void emailSupplier.send()} disabled={emailSupplier.sending}>
                <Mail {...ICON} /><span>{emailSupplier.sending ? 'Sending...' : 'Send to supplier'}</span>
              </Button>
            )}
            {(po.status === 'SUBMITTED' || po.status === 'PARTIALLY_RECEIVED') && (
              <Button variant="ghost" size="md"
                onClick={async () => {
                 const reason = await askPrompt({
                  title: `Cancel ${pcNo}?`, 
                  body: 'It will stop proceeding.', 
                  confirmLabel: 'Cancel PO', 
                  danger: true,
                  input: { label: 'Why it is cancelled', required: true },
                });
                if (reason === null) return;
                  cancel.mutate({id:po.id, reason}, {
                    onError: (err) => notify({ title: 'Cancel failed', body: err instanceof Error ? err.message : 'Something went wrong.', tone: 'error' }),
                  });
                }}
                disabled={cancel.isPending}>
                <Ban {...ICON} />
                <span>{cancel.isPending ? 'Cancelling…' : 'Cancel'}</span>
              </Button>
            )}
            {/* A "Permanently delete" button used to sit here on CANCELLED.
                It and its endpoint are gone (owner rule 2026-08-11: 不可以删
                只可以 cancel) — CANCELLED is terminal and the record stays. */}
            {(po.status === 'SUBMITTED' || po.status === 'PARTIALLY_RECEIVED') && (
              <Button variant="primary" size="md"
                onClick={() => navigate(`/scm/purchase-consignment-receives/new?fromPcOrder=${po.id}`)}>
                <span>Receive Goods</span>
              </Button>
            )}
            {(po.status === 'PARTIALLY_RECEIVED' || po.status === 'RECEIVED') && (
              <Button variant="ghost" size="md"
                onClick={() => navigate(`/scm/purchase-consignment-returns/new?fromPcOrder=${po.id}`)}>
                <span>Raise Return</span>
              </Button>
            )}
            {!isEditing ? (
              <Button variant="primary" size="md" onClick={enterEdit} disabled={hardLocked}>
                <Pencil {...ICON} />
                <span>Edit</span>
              </Button>
            ) : (
              <Button variant="primary" size="md" onClick={handleSave} disabled={savingDraft}>
                <Save {...ICON} />
                <span>{savingDraft ? 'Saving…' : 'Save'}</span>
              </Button>
            )}
          </div>
        }
      />

      {lockedDueToChildren && (
        <div className={styles.bannerWarn} style={{ marginBottom: 'var(--space-3)' }}>
          <strong>Has a Purchase Consignment Receive.</strong>{' '}
          Its supplier, currency, purchase location and line items are locked — cancel the downstream receive to change them. Dates and notes are still editable.
        </div>
      )}

      <SupplierCard
        po={po}
        draft={headerView}
        onField={setHeaderField}
        locked={hardLocked}
        identityLocked={lockedDueToChildren}
        isEditing={isEditing}
      />

      <section className={styles.card}>
        <header className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Line Items ({isEditing ? editLines.length : visibleItems.length})</h2>
          {isEditing && !isLocked && (
            <Button variant="primary" size="sm" onClick={startAddLine}>
              <Plus {...ICON} />
              <span>Add item</span>
            </Button>
          )}
        </header>

        {isEditing ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-3)' }}>
            {editLines.map((l, idx) => (
              <PcLineCard
                key={l.rid}
                index={idx}
                line={l}
                currency={po.currency}
                supplierId={poSupplierId}
                bindings={bindings}
                allSkus={allSkus}
                warehouses={warehousesForLines}
                maint={pickerMaint}
                fabrics={fabrics}
                onChange={(patch) => patchLine(l.rid, patch)}
                onPickBinding={(b) => pickBinding(l.rid, b)}
                onSetVariant={(k, v) => setVariant(l.rid, k, v)}
                onPendingItemPick={() => {}}
                onRemove={() => removeLine(l.rid)}
                disabled={isLocked}
              />
            ))}
            {editLines.length === 0 && (
              <p className={styles.emptyRow} style={{ padding: 'var(--space-3)' }}>
                No items yet — click "Add item" above.
              </p>
            )}
          </div>
        ) : visibleItems.length === 0 ? (
          <p className={styles.emptyRow}>No items yet.</p>
        ) : (
          <DataTable<PoItemRow>
            tableId={`pco-lines-${po.id}`}
            layoutFamily={DATA_TABLE_LAYOUT_FAMILIES.pcOrderLines} persistSort={false} persistFilters={false}
            rows={visibleItems}
            loading={false}
            getRowKey={(it) => it.id}
            emptyLabel="No line items"
            columns={[
              itemColumn<PoItemRow>((it) => ({ code: it.item_code, description: it.description || it.material_name, group: it.item_group, variants: it.variants, remark: it.notes })),
              textColumn<PoItemRow>('group', 'Group', (it) => it.item_group ?? it.material_kind, { width: '110px' }),
              remarkColumn<PoItemRow>((it) => it.notes),
              qtyColumn<PoItemRow>('qty', 'Qty', (it) => it.qty),
              moneyColumn<PoItemRow>('unit', 'Unit', (it) => it.unit_price_sen, (sen) => fmtRm(sen, po.currency)),
              moneyColumn<PoItemRow>('disc', 'Disc', (it) => it.discount_sen, (sen) => fmtRm(sen, po.currency), { dashWhenZero: true }),
              moneyColumn<PoItemRow>('total', 'Total', (it) => it.line_total_sen, (sen) => fmtRm(sen, po.currency), { strong: true }),
              textColumn<PoItemRow>('delivery', 'Delivery', (it) => it.delivery_date, { width: '110px' }),
              customColumn<PoItemRow>('received', 'Received', (it) => renderReceived(it), { width: '150px' }),
              customColumn<PoItemRow>('balance', 'Balance', (it) => {
                const balance = Math.max(0, it.qty - ((it as unknown as { received_qty?: number }).received_qty ?? 0));
                return <span style={{ fontWeight: balance > 0 ? 600 : 400, color: balance > 0 ? 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))' : 'var(--fg-muted)' }}>{balance > 0 ? balance : '—'}</span>;
              }, { width: '84px', align: 'right', value: (it) => Math.max(0, it.qty - ((it as unknown as { received_qty?: number }).received_qty ?? 0)) }),
            ]}
          />
        )}
      </section>

      <section className={styles.card}>
        <header className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Totals</h2>
        </header>
        <div className={styles.cardBody}>
          <div className={styles.totalsGrid}>
            <div className={styles.totalRow}>
              <span className={styles.totalLabel}>Subtotal</span>
              <span className={styles.totalValue}>{fmtRm(itemsSubtotal, po.currency)}</span>
            </div>
            <div className={styles.totalRow}>
              <span className={styles.totalLabel}>Tax</span>
              <span className={styles.totalValue}>{fmtRm(po.tax_sen, po.currency)}</span>
            </div>
            <div className={`${styles.totalRow} ${styles.grandTotalRow}`}>
              <span className={styles.totalLabel}>Total</span>
              <span className={`${styles.totalValue} ${styles.grandTotal}`}>{fmtRm(grandTotal, po.currency)}</span>
            </div>
          </div>
        </div>
      </section>
      <ConsignmentSoldSection kind="order" id={po.id} />
    </div>
  );
};


const SupplierCard = ({
  po, draft, onField, locked, identityLocked = false, isEditing = true,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  po: any;
  draft: HeaderDraft;
  onField: (k: keyof HeaderDraft, v: string) => void;
  locked: boolean;
  /** A live PC Receive exists: the inherited fields (supplier / currency /
   *  purchase location) freeze; the PCO's own dates + notes stay editable
   *  (owner 2026-08-20, §8 GAP-1). */
  identityLocked?: boolean;
  isEditing?: boolean;
}) => {
  const inheritedLocked = locked || identityLocked;
  const suppliersQ = useSuppliers();
  const suppliers = suppliersQ.data ?? [];
  const warehousesQ = useWarehouses();
  const warehouses = warehousesQ.data ?? [];
  const supplierIdForDetail = isEditing ? (draft.supplierId || null) : (po.supplier_id ?? null);
  const supplierDetail = useSupplierDetail(supplierIdForDetail);
  const supplier: SupplierRow | null = supplierDetail.data?.supplier ?? null;

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <h2 className={styles.cardTitle}>Supplier · Dates · Notes</h2>
      </header>
      <div className={styles.cardBody}>
        {!isEditing ? (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 'var(--space-3) var(--space-4)',
              fontFamily: 'var(--font-sans)',
              fontSize: 'var(--fs-13)',
            }}
          >
            <div style={{ gridColumn: 'span 2' }}>
              <InfoCell label="Supplier"
                value={po.supplier?.name ?? po.supplier?.code ?? supplier?.name ?? supplier?.code ?? null} />
            </div>
            <InfoCell label="Currency" value={po.currency || null} />
            <div />
            <InfoCell label="Contact" value={supplier?.contact_person ?? supplier?.attention ?? null} />
            <InfoCell label="Phone" value={formatPhone(supplier?.phone ?? supplier?.mobile) || null} />
            <InfoCell label="Email" value={supplierEmailList(supplier).join(", ") || null} />
            <div />
            <div style={{ gridColumn: 'span 2' }}>
              <InfoCell label="Address"
                value={[supplier?.address, supplier?.area, supplier?.postcode].filter(Boolean).join(', ') || null} />
            </div>
            <InfoCell label="Date" value={po.po_date || null} />
            <InfoCell label="Expected Delivery" value={po.expected_at || null} />
            <InfoCell label="Purchase Location"
              value={(() => {
                const wh = warehouses.find((w) => w.id === po.purchase_location_id);
                return wh ? wh.code : null;
              })()} />

          <div style={{ gridColumn: 'span 2' }}>
              <InfoCell label="Notes" value={po.notes || null} />
          </div>
          {po.status === 'CANCELLED' && (
            <div style={{ gridColumn: 'span 2' }}>
              <InfoCell label="Cancel reason" value={po.cancel_reason || null} />
            </div>
          )}
            {/* Raised from a product request (owner 2026-10-06) — the request it answers. */}
            {(() => {
              const pr = (po as { productRequest?: { id: string; requestNo: string; status: string } | null }).productRequest;
              return pr ? (
                <div>
                  <div style={{ fontSize: 'var(--fs-11)', textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--fg-muted)' }}>From Product Request</div>
                  <Link to="/scm/product-requests" style={{ fontFamily: 'var(--font-mono)', color: 'var(--c-orange)' }}>{pr.requestNo}</Link>
                </div>
              ) : null;
            })()}
          </div>
        ) : (
        <div className={styles.formGrid4}>
          <label className={styles.field} style={{ gridColumn: 'span 2' }}>
            <span className={styles.fieldLabel}>Supplier *</span>
            <span className={styles.selectWrap}>
              <select className={styles.fieldSelect} value={draft.supplierId} disabled={inheritedLocked}
                onChange={(e) => onField('supplierId', e.target.value)}>
                <option value="">— Pick supplier —</option>
                {sortByText(suppliers).map((s) => (
                  <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
                ))}
              </select>
              <ChevronDown size={14} strokeWidth={1.75} className={styles.selectChevron} />
            </span>
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Currency</span>
            <span className={styles.selectWrap}>
              <select className={styles.fieldSelect} value={draft.currency} disabled={inheritedLocked}
                onChange={(e) => onField('currency', e.target.value)}>
                <option value="MYR">MYR</option>
                <option value="RMB">RMB</option>
                <option value="USD">USD</option>
                <option value="SGD">SGD</option>
              </select>
              <ChevronDown size={14} strokeWidth={1.75} className={styles.selectChevron} />
            </span>
          </label>
          <div />
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Date</span>
            <DateField fullWidth className={styles.fieldInput} value={draft.poDate} disabled={locked} onChange={(iso) => onField('poDate', iso)}/>
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Expected Delivery</span>
            <DateField
              fullWidth
              className={styles.fieldInput}
              value={draft.expectedAt}
              disabled={locked}
              onChange={(iso) => onField('expectedAt', iso)}
            />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Purchase Location</span>
            <span className={styles.selectWrap}>
              <select className={styles.fieldSelect} value={draft.purchaseLocationId} disabled={inheritedLocked}
                onChange={(e) => onField('purchaseLocationId', e.target.value)}>
                <option value="">— No default —</option>
                {sortByText(warehouses.filter((w) => w.is_active)).map((w) => (
                  <option key={w.id} value={w.id}>{w.code}</option>
                ))}
              </select>
              <ChevronDown size={14} strokeWidth={1.75} className={styles.selectChevron} />
            </span>
          </label>
          <label className={styles.field} style={{ gridColumn: 'span 2' }}>
            <span className={styles.fieldLabel}>Notes</span>
            <input className={styles.fieldInput} value={draft.notes} disabled={locked}
              onChange={(e) => onField('notes', e.target.value)} />
          </label>
        </div>
        )}

        {supplier && (
          <div
            style={{
              marginTop: 'var(--space-3)',
              padding: 'var(--space-3) var(--space-4)',
              background: 'var(--c-cream)',
              border: '1px solid var(--line)',
              borderRadius: 'var(--radius-md)',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 'var(--space-3) var(--space-4)',
              fontFamily: 'var(--font-sans)',
              fontSize: 'var(--fs-13)',
            }}
          >
            <InfoCell label="Supplier code" value={supplier.code} />
            <InfoCell label="Contact"       value={supplier.contact_person ?? supplier.attention} />
            <InfoCell label="Phone"         value={formatPhone(supplier.phone ?? supplier.mobile)} />
            <InfoCell label="Payment terms" value={supplier.payment_terms} />
            <InfoCell label="Email"         value={supplierEmailList(supplier).join(", ") || null} />
            <InfoCell label="TIN"           value={supplier.tin_number} />
            <InfoCell label="Country / state" value={[supplier.country, supplier.state].filter(Boolean).join(' / ') || null} />
            <InfoCell label="Bindings count" value={String(supplierDetail.data?.bindings?.length ?? 0)} />
            <div style={{ gridColumn: '1 / -1', color: 'var(--fg-muted)' }}>
              <span style={{ fontSize: 'var(--fs-11)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                Address ·
              </span>{' '}
              {[supplier.address, supplier.area, supplier.postcode].filter(Boolean).join(', ') || '—'}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

function InfoCell({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className={value ? undefined : "max-md:!hidden"}>
      <div style={{
        fontSize: "var(--fs-11)",
        textTransform: "uppercase",
        letterSpacing: "0.06em",
        color: "var(--fg-muted)",
        marginBottom: 2,
      }}>{label}</div>
      <div style={{ color: value ? "var(--fg)" : "var(--fg-muted)" }}>{value || "—"}</div>
    </div>
  );
}
