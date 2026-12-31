// ----------------------------------------------------------------------------
// PurchaseConsignmentReturnDetail — full-page route at
// /scm/purchase-consignment-returns/:id.
//
// Faithful clone of PurchaseReturnDetail.tsx: a draft-style View → Edit →
// Save/Back machine. It reuses the SAME shared components UNCHANGED —
// MoneyInput, the supplier picker + supplier data hooks. Only the queries are
// repointed at `/purchase-consignment-returns` (the pc-return hooks) and links
// go back to /scm/purchase-consignment-returns.
//
// T12 (owner 2026-06-19) — Edit mode on an EXISTING MANUAL line (no
// pc_receive_item_id) gains an editable Description + the shared PcVariantEditor
// for bedframe/sofa. Receive-sourced lines keep identity + variants read-only.
// (Owner decision: NO manual free-add — variant editing only.)
//
// Dropped from the PR clone (per scope): nothing structural — Print PDF +
// Relationship Map stay (vendored).
// ----------------------------------------------------------------------------

import { Fragment, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { DataTable } from '../../components/DataTable';
import { DATA_TABLE_LAYOUT_FAMILIES } from '../../components/dataTableLayoutFamilies';
import { itemColumn, remarkColumn, qtyColumn, moneyColumn, customColumn, textColumn } from './consignment-line-columns';
import { scmListReturnTo } from '../../lib/scmListReturn';
import { useSetBreadcrumbs } from '../../hooks/useBreadcrumbs';
import { DocumentHistoryDrawer } from './DocumentHistoryDrawer';
import { ConsignmentRelationshipMapButton } from '../../components/scm-v2/ConsignmentRelationshipMap';
import { SkeletonDetailPage } from '../../vendor/scm/components/Skeleton';
import {
  ArrowLeft, Pencil, Printer, Trash2, Save, Ban, ChevronDown, History,
} from 'lucide-react';
import { Button } from '@2990s/design-system';
import { buildVariantSummary, fmtDateOrDash, fmtSen } from '@2990s/shared';
import { formatPhone } from '@2990s/shared/phone';
import {
  usePurchaseConsignmentReturnDetail,
  useUpdatePurchaseConsignmentReturnHeader,
  useUpdatePurchaseConsignmentReturnItem,
  useDeletePurchaseConsignmentReturnItem,
  useCancelPurchaseConsignmentReturn,
} from '../../vendor/scm/lib/purchase-consignment-return-queries';
import { useSuppliers, useSupplierDetail, type SupplierRow } from '../../vendor/scm/lib/suppliers-queries';
import { useMaintenanceConfig } from '../../vendor/scm/lib/mfg-products-queries';
import { useFabricTrackings } from '../../vendor/scm/lib/fabric-queries';
import { ItemGroupPill } from '../../vendor/scm/lib/category-badges';
import { PcVariantEditor } from '../../vendor/scm/components/PcVariantEditor';
import { MoneyInput } from '../../vendor/scm/components/MoneyInput';
import { NumberInput } from '../../vendor/scm/components/NumberInput';
import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { StatusPill } from '../../vendor/scm/components/StatusPill';
import { sortByText } from '../../vendor/scm/lib/sort-options';
import styles from './SalesOrderDetail.module.css';
import { DetailLoadFailure } from './DetailLoadFailure';
import { PageHeader } from '../../components/Layout';
import { PrintPreviewModal, usePrintPreview } from '../../components/scm-v2/PrintPreviewModal';
import type { PdfAction } from '../../vendor/scm/lib/pdf-common';
import { computeTotalHeight, isTotalHeightCategory, isTotalHeightPart } from '../../vendor/shared/total-height';
import { DateField } from "../../vendor/scm/components/DateField";
import { supplierEmailList } from "../../vendor/shared/supplier-emails";

const ICON = { size: 16, strokeWidth: 1.75 } as const;
const SM_ICON = { size: 14, strokeWidth: 1.75 } as const;

const fmtRm = (centi: number | null | undefined): string => fmtSen(centi ?? 0);

type HeaderDraft = {
  supplierId: string;
  returnDate: string;
  reason: string;
  creditNoteRef: string;
  notes: string;
  supplierReplaces: 'yes' | 'no';
};
type LineDraft = {
  qty: number;
  unitPriceSen: number;
  materialName: string;
  itemGroup: string | null;
  variants: Record<string, unknown> | null;
};

type PrItemRow = Record<string, unknown> & {
  id: string;
  item_code: string;
  material_name: string;
  qty_returned: number;
  unit_price_sen: number;
  line_refund_sen?: number;
  item_group?: string | null;
  material_kind?: string | null;
  description?: string | null;
  variants?: Record<string, unknown> | null;
  pc_receive_item_id?: string | null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const headerSnapshot = (p: any): HeaderDraft => ({
  supplierId:    p.supplier_id ?? '',
  returnDate:    (p.return_date ?? '').slice(0, 10),
  reason:        p.reason ?? '',
  creditNoteRef: p.credit_note_ref ?? '',
  notes:         p.notes ?? '',
  supplierReplaces: p.supplier_replaces === true ? 'yes' : 'no',
});

const lineSnapshot = (it: PrItemRow): LineDraft => ({
  qty:            it.qty_returned,
  unitPriceSen: it.unit_price_sen,
  materialName:   it.description ?? it.material_name ?? '',
  itemGroup:      it.item_group ?? null,
  variants:       (it.variants as Record<string, unknown> | null) ?? null,
});

export const PurchaseConsignmentReturnDetail = () => {
  const { id } = useParams<{ id: string }>();
  const detail = usePurchaseConsignmentReturnDetail(id ?? null);
  const updateHeader = useUpdatePurchaseConsignmentReturnHeader();
  const updateItem = useUpdatePurchaseConsignmentReturnItem();
  const deleteItem = useDeletePurchaseConsignmentReturnItem();
  const askConfirm = useConfirm();
  const notify = useNotify();
  const cancel = useCancelPurchaseConsignmentReturn();

  const pr = detail.data?.purchaseReturn ?? null;
  const items = (detail.data?.items ?? []) as PrItemRow[];

  const maintQ = useMaintenanceConfig('master');
  const maint  = maintQ.data?.data ?? null;
  const fabrics = useFabricTrackings().data ?? [];

  const [searchParams] = useSearchParams();
  const [isEditing, setIsEditing] = useState(() => searchParams.get('edit') === '1');

  const [headerDraft, setHeaderDraft] = useState<HeaderDraft | null>(null);
  const [lineDrafts, setLineDrafts] = useState<Record<string, LineDraft>>({});
  const [savingDraft, setSavingDraft] = useState(false);

  const isLocked = pr ? pr.status !== 'POSTED' : true;

  useEffect(() => {
    if (isLocked && isEditing) {
      setIsEditing(false);
      setHeaderDraft(null);
      setLineDrafts({});
    }
  }, [isLocked, isEditing]);

  const visibleItems = items;
  const lineOf = (it: PrItemRow): LineDraft => lineDrafts[it.id] ?? lineSnapshot(it);
  const lineTotalOf = (it: PrItemRow): number => {
    if (!isEditing) return it.line_refund_sen ?? (it.qty_returned * it.unit_price_sen);
    const d = lineOf(it);
    return d.qty * d.unitPriceSen;
  };
  const refundTotal = visibleItems.reduce((s, it) => s + lineTotalOf(it), 0);

  const deliverPrintPdf = (action: PdfAction) => {
    if (!pr) return;
    const pdfHeader = {
      return_number: pr.return_number,
      status: String(pr.status),
      return_date: pr.return_date ?? '',
      reason: pr.reason ?? null,
      refund_sen: refundTotal,
      credit_note_ref: pr.credit_note_ref ?? null,
      notes: pr.notes ?? null,
      supplier_id: pr.supplier_id ?? null,
      supplier: pr.supplier ?? undefined,
    };
    const pdfItems = items.map((it) => ({
      item_code: it.item_code,
      material_name: it.material_name,
      qty_returned: it.qty_returned,
      unit_price_sen: it.unit_price_sen,
      line_refund_sen: it.line_refund_sen ?? (it.qty_returned * it.unit_price_sen),
      reason: null,
      item_group: it.item_group ?? null,
      description: it.description ?? null,
      variants: it.variants ?? null,
    }));
    return import('../../vendor/scm/lib/purchase-return-pdf')
      .then(({ generatePurchaseReturnPdf }) =>
        generatePurchaseReturnPdf(pdfHeader as never, pdfItems as never, {
          docTitle: 'PURCHASE CONSIGNMENT RETURN', docNoLabel: 'Return No',
          amountLabel: 'Value', totalLabel: 'TOTAL VALUE', action,
        }))
      .catch((e) => notify({ title: 'PDF generation failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' }));
  };
  const print = usePrintPreview(deliverPrintPdf);

  const [historyOpen, setHistoryOpen] = useState(false);
  const lineMode: 'view' | 'edit' = isEditing ? 'edit' : 'view';
  useSetBreadcrumbs([
    { label: 'PC Returns', to: scmListReturnTo('/scm/purchase-consignment-returns') },
    { label: pr?.return_number || id || '' },
  ]);

  if (detail.isPending) {
    return <SkeletonDetailPage />;
  }
  if (detail.isError || !pr) {
    return (
      <div className="space-y-4">
        <Link to={scmListReturnTo('/scm/purchase-consignment-returns')} className={styles.backBtn}>
          <ArrowLeft {...ICON} />
          <span>Back</span>
        </Link>
        <DetailLoadFailure noun="Purchase consignment return" error={detail.isError ? detail.error : null} onRetry={() => void detail.refetch()} retrying={detail.isFetching} />
      </div>
    );
  }

  const headerView = headerDraft ?? headerSnapshot(pr);

  const setHeaderField = (k: keyof HeaderDraft, v: string) => {
    setHeaderDraft((h) => ({ ...(h ?? headerSnapshot(pr)), [k]: v }));
  };

  const setLine = (it: PrItemRow, patch: Partial<LineDraft>) =>
    setLineDrafts((prev) => ({ ...prev, [it.id]: { ...(prev[it.id] ?? lineSnapshot(it)), ...patch } }));

  const setVariant = (it: PrItemRow, key: string, value: unknown) =>
    setLineDrafts((prev) => {
      const cur = prev[it.id] ?? lineSnapshot(it);
      const variants: Record<string, unknown> = { ...(cur.variants ?? {}), [key]: value };
      if (isTotalHeightCategory(cur.itemGroup) && isTotalHeightPart(key)) {
        variants.totalHeight = computeTotalHeight(cur.itemGroup, variants);
      }
      return { ...prev, [it.id]: { ...cur, variants } };
    });

  const enterEdit = () => {
    setHeaderDraft(null);
    setLineDrafts({});
    setIsEditing(true);
  };

  const handleSave = async () => {
    if (savingDraft) return;
    setSavingDraft(true);
    try {
      if (headerDraft) {
        const { supplierReplaces, ...fields } = headerDraft;
        await updateHeader.mutateAsync({
          id: pr.id, ...fields,
          ...(supplierReplaces === headerSnapshot(pr).supplierReplaces ? {} : { supplierReplaces: supplierReplaces === 'yes' }),
        });
      }
      for (const it of items) {
        const d = lineDrafts[it.id];
        if (!d) continue;
        const snap = lineSnapshot(it);
        const manual = !it.pc_receive_item_id;
        const identityChanged = manual && (
          d.materialName !== snap.materialName ||
          (d.itemGroup ?? '') !== (snap.itemGroup ?? '') ||
          JSON.stringify(d.variants ?? {}) !== JSON.stringify(snap.variants ?? {})
        );
        const changed =
          d.qty !== it.qty_returned ||
          d.unitPriceSen !== it.unit_price_sen ||
          identityChanged;
        if (changed) {
          await updateItem.mutateAsync({
            id: pr.id, itemId: it.id,
            qty: d.qty, unitPriceSen: d.unitPriceSen,
            ...(manual ? {
              materialName: d.materialName,
              description:  d.materialName,
              itemGroup:    d.itemGroup ?? undefined,
              variants:     d.variants ?? {},
            } : {}),
          });
        }
      }
      setIsEditing(false);
      setHeaderDraft(null);
      setLineDrafts({});
    } catch (e) {
      notify({ title: 'Save failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
    } finally {
      setSavingDraft(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader back={scmListReturnTo('/scm/purchase-consignment-returns')}
        eyebrow="Procurement"
        title={`${pr.return_number} — ${pr.supplier?.name ?? pr.supplier?.code ?? '—'}`}
        actions={
          <div className={styles.actions}>
            <div className={styles.totalRail}>
              <span className={styles.totalRailLabel}>Refund</span>
              <span className={styles.totalRailValue}>{fmtRm(refundTotal)}</span>
            </div>
            <StatusPill docType="pr" status={pr.status} />
            <ConsignmentRelationshipMapButton type="pcrn" id={pr.id} docLabel={pr.return_number} />
            <Button variant="ghost" size="md" onClick={() => setHistoryOpen(true)}>
              <History {...ICON} /><span>History</span>
            </Button>
            {historyOpen && (
              <DocumentHistoryDrawer doc="PC_RETURN" id={String(pr.id)}
                label={pr.return_number} onClose={() => setHistoryOpen(false)} />
            )}
            <Button variant="ghost" size="md" onClick={print.openPreview}>
              <Printer {...ICON} /><span>Print PDF</span>
            </Button>
            <PrintPreviewModal
              open={print.open}
              onClose={print.close}
              docTitle="Purchase Consignment Return"
              docNo={pr.return_number}
              rows={[
                { label: 'Supplier', value: pr.supplier?.name ?? pr.supplier?.code ?? '—' },
                { label: 'Return date', value: pr.return_date ? fmtDateOrDash(pr.return_date) : '—' },
                { label: 'Items', value: `${items.length} line${items.length === 1 ? '' : 's'}` },
                { label: 'Goods value', value: fmtRm(refundTotal) },
              ]}
              {...print.handlers}
            />
            {pr.status !== 'CANCELLED' && pr.status !== 'COMPLETED' && (
              <Button variant="ghost" size="md"
                onClick={async () => {
                  if (!(await askConfirm({
                    title: `Cancel return ${pr.return_number}?`,
                    body: 'This reverses the return — the goods are put back into stock. Line items stay for audit.',
                    confirmLabel: 'Cancel Return',
                    danger: true,
                  }))) return;
                  cancel.mutate(pr.id, {
                    onError: (err) => notify({ title: 'Cancel failed', body: err instanceof Error ? err.message : 'Something went wrong.', tone: 'error' }),
                  });
                }}
                disabled={cancel.isPending}>
                <Ban {...ICON} />
                <span>{cancel.isPending ? 'Cancelling…' : 'Cancel'}</span>
              </Button>
            )}
            {!isEditing ? (
              <Button variant="primary" size="md" onClick={enterEdit} disabled={isLocked}>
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

      <SupplierCard
        pr={pr}
        draft={headerView}
        onField={setHeaderField}
        locked={isLocked}
        isEditing={isEditing}
      />

      <section className={styles.card}>
        <header className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Line Items ({visibleItems.length})</h2>
        </header>

        {visibleItems.length === 0 ? (
          <p className={styles.emptyRow}>No items on this return.</p>
        ) : lineMode === 'view' ? (
          <DataTable<PrItemRow>
            tableId={`pct-lines-${pr.id}`}
            layoutFamily={DATA_TABLE_LAYOUT_FAMILIES.pcReturnLines} persistSort={false} persistFilters={false}
            rows={visibleItems}
            loading={false}
            getRowKey={(it) => it.id}
            emptyLabel="No line items"
            columns={[
              itemColumn<PrItemRow>((it) => ({ code: it.item_code, description: it.description || it.material_name, group: it.item_group, variants: it.variants, remark: it.notes as string | null | undefined })),
              textColumn<PrItemRow>('group', 'Group', (it) => it.item_group ?? it.material_kind, { width: '110px' }),
              textColumn<PrItemRow>('warehouse', 'Warehouse', (it) => it.warehouse_code as string | null, { width: '120px' }),
              remarkColumn<PrItemRow>((it) => it.notes as string | null | undefined),
              qtyColumn<PrItemRow>('qty', 'Qty', (it) => it.qty_returned),
              moneyColumn<PrItemRow>('unit', 'Unit', (it) => it.unit_price_sen, (sen) => fmtRm(sen)),
              moneyColumn<PrItemRow>('total', 'Total', (it) => lineTotalOf(it), (sen) => fmtRm(sen), { strong: true }),
            ]}
          />
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Item</th>
                <th>Group</th>
                <th>Warehouse</th>
                <th className={styles.tableRight}>Qty</th>
                <th className={styles.tableRight}>Unit</th>
                <th className={styles.tableRight}>Total</th>
                {isEditing && <th className={styles.tableRight}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((it) => {
                const d = lineOf(it);
                const manual = !it.pc_receive_item_id;
                const showVariantEditor =
                  isEditing && manual && !isLocked &&
                  (d.itemGroup === 'bedframe' || d.itemGroup === 'sofa') && !!maint;
                return (
                  <Fragment key={it.id}>
                  <tr>
                    <td>
                      <div className={styles.codeCell}>{it.item_code}</div>
                      {(() => {
                        const summary = buildVariantSummary(it.item_group ?? null, it.variants as Record<string, unknown> | null)
                          || it.description
                          || it.material_name;
                        return summary ? <div className={styles.muted} style={{ fontSize: 'var(--fs-11)' }}>{summary}</div> : null;
                      })()}
                    </td>
                    <td className={styles.muted}>{it.item_group ?? it.material_kind ?? '—'}</td>
                    <td className={styles.muted}>{(it.warehouse_code as string | null) ?? '—'}</td>

                    {isEditing ? (
                      <>
                        <td className={styles.tableRight}>
                          <NumberInput
                            sign="unsigned"
                            decimal={false}
                            className={styles.fieldInput}
                            style={{ width: 70, textAlign: 'right' }}
                            value={d.qty}
                            disabled={isLocked}
                            onValueChange={(n) => setLine(it, { qty: n ?? 0 })}
                          />
                        </td>
                        <td className={styles.tableRight}>
                          <MoneyInput bare selectOnFocus inputClassName={styles.fieldInput}
                            style={{ width: 110, textAlign: 'right' }}
                            valueSen={d.unitPriceSen}
                            disabled={isLocked}
                            onCommit={(sen) => setLine(it, { unitPriceSen: sen ?? 0 })} />
                        </td>
                        <td className={styles.priceCell}>{fmtRm(d.qty * d.unitPriceSen)}</td>
                        <td>
                          <span className={styles.actionsCell}>
                            <button type="button"
                              className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                              title="Remove line" disabled={isLocked || deleteItem.isPending}
                              /* Commander 2026-06-15 — confirm before delete (no
                                 more 裸奔). */
                              onClick={async () => {
                                if (isLocked) return;
                                if (await askConfirm({
                                  title: 'Remove this line?',
                                  body: "The line is removed from this consignment return.",
                                  confirmLabel: 'Remove',
                                  danger: true,
                                })) {
                                  deleteItem.mutate({ id: pr.id, itemId: it.id });
                                }
                              }}>
                              <Trash2 {...SM_ICON} />
                            </button>
                          </span>
                        </td>
                      </>
                    ) : (
                      <>
                        <td className={styles.tableRight}>{it.qty_returned}</td>
                        <td className={styles.tableRight}>{fmtRm(it.unit_price_sen)}</td>
                        <td className={styles.priceCell}>{fmtRm(lineTotalOf(it))}</td>
                      </>
                    )}
                  </tr>
                  {isEditing && manual && (
                    <tr>
                      <td colSpan={7} style={{ background: 'var(--c-paper)', borderTop: 'none' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', padding: 'var(--space-2) 0' }}>
                          <label className={styles.field} style={{ maxWidth: 480 }}>
                            <span className={styles.fieldLabel}>Description</span>
                            <input
                              type="text" value={d.materialName} disabled={isLocked}
                              onChange={(e) => setLine(it, { materialName: e.target.value })}
                              className={styles.fieldInput}
                            />
                          </label>
                          {showVariantEditor && (
                            <div style={{ background: 'var(--c-cream)', border: '1px solid var(--line)', borderRadius: 'var(--radius-md)', padding: 'var(--space-3)' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                                {d.itemGroup && <ItemGroupPill group={d.itemGroup} />}
                                <span style={{ fontFamily: 'var(--font-button)', fontSize: 'var(--fs-11)', fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--fg-muted)' }}>{d.itemGroup} Variants</span>
                              </div>
                              <PcVariantEditor
                                category={d.itemGroup ?? ''}
                                itemCode={it.item_code}
                                variants={(d.variants ?? {}) as Record<string, unknown>}
                                onChange={(k, v) => setVariant(it, k, v)}
                                fabrics={fabrics}
                                maint={maint!}
                              />
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className={styles.card}>
        <header className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Totals</h2>
        </header>
        <div className={styles.cardBody}>
          <div className={styles.totalsGrid}>
            <div className={`${styles.totalRow} ${styles.grandTotalRow}`}>
              <span className={styles.totalLabel}>Total Refund</span>
              <span className={`${styles.totalValue} ${styles.grandTotal}`}>{fmtRm(refundTotal)}</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};


const SupplierCard = ({
  pr, draft, onField, locked, isEditing = true,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pr: any;
  draft: HeaderDraft;
  onField: (k: keyof HeaderDraft, v: string) => void;
  locked: boolean;
  isEditing?: boolean;
}) => {
  const suppliersQ = useSuppliers();
  const suppliers = suppliersQ.data ?? [];
  const supplierIdForDetail = isEditing ? (draft.supplierId || null) : (pr.supplier_id ?? null);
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
                value={pr.supplier?.name ?? pr.supplier?.code ?? supplier?.name ?? supplier?.code ?? null} />
            </div>
            <InfoCell label="Return Date" value={pr.return_date ? fmtDateOrDash(pr.return_date) : null} />
            <InfoCell label="Credit Note Ref" value={pr.credit_note_ref || null} />
            <div style={{ gridColumn: 'span 2' }}>
              <InfoCell label="Reason" value={pr.reason || null} />
            </div>
            <div style={{ gridColumn: 'span 2' }}>
              <InfoCell label="Notes" value={pr.notes || null} />
            </div>
            <div style={{ gridColumn: 'span 2' }}>
              <InfoCell label="Supplier sends a replacement"
                value={draft.supplierReplaces === 'yes' ? 'Yes — the PC Order re-opens for it' : 'No — the PC Order stays received'} />
            </div>
          </div>
        ) : (
        <div className={styles.formGrid4}>
          <label className={styles.field} style={{ gridColumn: 'span 2' }}>
            <span className={styles.fieldLabel}>Supplier *</span>
            <span className={styles.selectWrap}>
              <select className={styles.fieldSelect} value={draft.supplierId} disabled={locked}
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
            <span className={styles.fieldLabel}>Return Date</span>
            <DateField
              fullWidth
              className={styles.fieldInput}
              value={draft.returnDate}
              disabled={locked}
              onChange={(iso) => onField('returnDate', iso)}
            />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Credit Note Ref</span>
            <input className={styles.fieldInput} value={draft.creditNoteRef} disabled={locked}
              onChange={(e) => onField('creditNoteRef', e.target.value)} />
          </label>
          <label className={styles.field} style={{ gridColumn: 'span 2' }}>
            <span className={styles.fieldLabel}>Reason</span>
            <input className={styles.fieldInput} value={draft.reason} disabled={locked}
              onChange={(e) => onField('reason', e.target.value)} />
          </label>
          <label className={styles.field} style={{ gridColumn: 'span 2' }}>
            <span className={styles.fieldLabel}>Notes</span>
            <input className={styles.fieldInput} value={draft.notes} disabled={locked}
              onChange={(e) => onField('notes', e.target.value)} />
          </label>
          <label className={styles.field} style={{ gridColumn: 'span 2' }}>
            <span className={styles.fieldLabel}>Supplier sends a replacement?</span>
            <select className={styles.fieldInput} value={draft.supplierReplaces} disabled={locked}
              onChange={(e) => onField('supplierReplaces', e.target.value)}>
              <option value="no">No — the PC Order stays received</option>
              <option value="yes">Yes — the PC Order re-opens for the replacement</option>
            </select>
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
            <InfoCell label="Phone"         value={formatPhone(supplier.phone ?? supplier.mobile) || null} />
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
