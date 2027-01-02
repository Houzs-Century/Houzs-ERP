
import { lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Link } from 'react-router-dom';
import { ArrowLeft, ImageOff, ImagePlus, Save, Store, Trash2, Wand2, X, Power, PowerOff } from 'lucide-react';
import { LazySlot } from '../../components/LazySlot';
import { Button } from '../../components/Button';
import { PageHeader } from '../../components/Layout';
import { NumberInput } from '../../vendor/scm/components/NumberInput';
import { maintActiveValues, fmtSen } from '@2990s/shared';
import {
  useProductModel, useUpdateProductModel, useDeleteProductModel, useGenerateModelSkus,
  useActivateOneShot, useBrandingPool, useUploadProductModelPhoto,
  type AllowedOptions, type AllowedOptions as AOpts, type ModelSkuRow,
} from '../../vendor/scm/lib/product-models-queries';
import { DataTable } from '../../components/DataTable';
import { useMaintenanceConfig, useUpdateMfgProductStatus, useSpecialAddons, mfgCategoryLabel } from '../../vendor/scm/lib/mfg-products-queries';
import { isSingleSkuCategory } from '../../vendor/scm/lib/product-categories-store';
import { useFabricLibrary } from '../../vendor/scm/lib/queries';
import { useFabricColoursActive } from '../../vendor/scm/lib/fabric-queries';
import { FabricSeriesChips } from './products/FabricSeriesChips';
import { CategorySwapSelect } from '../../vendor/scm/components/CategorySwapSelect';
import { useAuth } from '../../auth/AuthContext';
import { prepareImageForUpload } from '../../lib/imagePipeline';
import { canViewProductCost } from '../../auth/salesAccess';
import { resolveSizeInfo } from '../../vendor/scm/lib/size-info';
import styles from './ProductModelDetail.module.css';
import { SkeletonDetailPage } from '../../vendor/scm/components/Skeleton';
import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { sortByText } from '../../vendor/scm/lib/sort-options';
import { MODEL_DEFAULT_AXES, pickDefaultVariants } from '../../vendor/shared/model-default-variants';
import { PhotoGallery as ProductModelPhotoGallery } from '../../components/scm-v2/PhotoGallery';

const AssignSupplierDialog = lazy(() =>
  import('./ProductModels').then((m) => ({ default: m.ModularAssignSupplierDialog })));

const ICON = { size: 14, strokeWidth: 1.75 } as const;

const CARD = 'flex flex-col gap-4 rounded-lg border border-border bg-surface p-5 shadow-stone';

const BANNER_ERR =
  'rounded-lg border border-err/40 bg-err/10 px-4 py-3 text-[14px] text-err';
const BANNER_ERR_SM =
  'rounded-lg border border-err/40 bg-err/10 px-3 py-2 text-[12px] text-err';

const BACK_LINK =
  'inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-surface px-3 text-[11px] font-semibold uppercase tracking-wider text-ink-secondary transition-colors hover:border-primary/40 hover:bg-primary-soft hover:text-primary';

const API_URL =
  ((import.meta.env.VITE_API_URL ||
    (import.meta.env.PROD ? '' : 'https://autocount-sync-api.houzs-erp.workers.dev')) as string) +
  '/api/scm';
const resolveModelPhotoUrl = (u: string | null | undefined): string | undefined => {
  if (!u) return undefined;
  if (/^https?:\/\//i.test(u) || u.startsWith('data:')) return u;
  return API_URL ? `${API_URL}${u.startsWith('/') ? '' : '/'}${u}` : u;
};

const FALLBACK_SOFA_COMPARTMENTS = [
  '1A(LHF)', '1A(RHF)', '1B(LHF)', '1B(RHF)', '1NA', '1S',
  '2A(LHF)', '2A(RHF)', '2B(LHF)', '2B(RHF)', '2NA', '2S',
  '3S', 'CNR', 'L(LHF)', 'L(RHF)', 'STOOL', 'Console',
];

const FALLBACK_BEDFRAME_SIZES = ['K', 'Q', 'S', 'SS', 'SK', 'SP'];
const FALLBACK_MATTRESS_SIZES = ['K', 'Q', 'S', 'SS'];

// PR #119 — Commander 2026-05-26: "Model detail 页面（DASDA 那个）不该
// 跳出去独立 URL，应该在 Modular tab 内嵌入". Same component now powers
// two surfaces:
//   1. /product-models/:id route (direct deep-link, full-page chrome)
//   2. <Drawer> overlay on the Modular tab (no route change)
// `modelId` prop wins over the URL param; `onClose` swaps the header's
// back-link for an ✕ button and re-routes the delete-success callback
// to the parent state instead of navigate('/products').
export const ProductModelDetail = ({
  modelId,
  onClose,
}: {
  modelId?: string;
  onClose?: () => void;
} = {}) => {
  const { id: paramId } = useParams<{ id: string }>();
  const id = modelId ?? paramId;
  const embedded = Boolean(modelId);
  /* Owner 2026-07-17 — cost price is director-only; see canViewProductCost.
     Until now this page carried NO auth of any kind (no useAuth, no pageAccess,
     no costing gate): every SKU's cost_price_sen printed to anyone who could
     reach the route. Same column exists on mobile (MobileModuleList products
     browse) and is gated by the same helper there, so the two platforms answer
     identically — the ruling's other half. */
  const { user: costUser } = useAuth();
  const showCost = canViewProductCost(costUser);
  const navigate = useNavigate();
  const { data, isPending, error } = useProductModel(id);
  const updateMut = useUpdateProductModel();
  const deleteMut = useDeleteProductModel();
  const generateMut = useGenerateModelSkus();
  const statusMut = useUpdateMfgProductStatus();
  const activateOneShotMut = useActivateOneShot();
  const uploadPhotoMut = useUploadProductModelPhoto();
  const maintenance = useMaintenanceConfig('master');
  const askConfirm = useConfirm();
  const notify = useNotify();
  const [assigning, setAssigning] = useState(false);
  const brandingPool = useBrandingPool();
  const fabricLibQ = useFabricLibrary();
  const fabricColoursQ = useFabricColoursActive();
  const coloursBySeries = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const c of fabricColoursQ.data ?? []) out.set(c.fabricId, [...(out.get(c.fabricId) ?? []), c.colourId]);
    return out;
  }, [fabricColoursQ.data]);

  const specialAddonsQ = useSpecialAddons();
  const specialsByCategory = useMemo(() => {
    const rows = (specialAddonsQ.data ?? [])
      .filter((r) => r.active)
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder || (a.code ?? '').localeCompare(b.code ?? ''));
    const pick = (cat: string) => rows.filter((r) => r.categories.includes(cat)).map((r) => r.code);
    return { bedframe: pick('BEDFRAME'), sofa: pick('SOFA') };
  }, [specialAddonsQ.data]);

  const [branding, setBranding] = useState('');
  const [modelCode, setModelCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [allowed, setAllowed] = useState<AllowedOptions>({});
  const [defaults, setDefaults] = useState<Record<string, string>>({});
  const [addCodesOpen, setAddCodesOpen] = useState(false);

  // PR #97 — Commander 2026-05-26: "可以放照片的啊，为什么不能放呢". Photo
  // upload lives next to Model info, drives `product_models.photo_url` via
  // the existing PATCH /product-models/:id route. Storage: Supabase Storage
  // 'model-photos' bucket (migration 0066, public read / staff write).
  // Auto-save on upload so commander doesn't have to also hit "Save changes".
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoError,     setPhotoError]     = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  // PR #87 — Commander 2026-05-26: "正常 Allow Option 都是全开的，只有关起来
  // 的" (= "Allow Options should default to all-on; only what you turn off is
  // excluded"). Mental model flipped: instead of "tick the ones you offer",
  // every relevant pool key gets pre-filled with the full Maintenance pool
  // on first load. Toggle-off = exclusion. Empty list still means "no
  // restriction" downstream — the auto-fill is a UX layer only.
  const cfg = maintenance.data?.data;
  useEffect(() => {
    if (!data?.model) return;
    setBranding(data.model.branding ?? '');
    setModelCode(data.model.model_code);
    setName(data.model.name);
    setDescription(data.model.description ?? '');
    setDefaults(data.model.default_variants ?? {});

    const saved = data.model.allowed_options ?? {};
    const next: AllowedOptions = { ...saved };
    const fillIfEmpty = (key: keyof AllowedOptions, pool: string[]) => {
      const cur = (next as Record<string, unknown>)[key];
      if (pool.length > 0 && (!Array.isArray(cur) || cur.length === 0)) {
        (next as Record<string, unknown>)[key] = [...pool];
      }
    };
    const sofaComps = maintActiveValues(cfg?.sofaCompartments ?? FALLBACK_SOFA_COMPARTMENTS);
    const sofaSizes = maintActiveValues(cfg?.sofaSizes ?? ['24', '26', '28', '30', '32', '35']);
    const sofaLegs  = (cfg?.sofaLegHeights ?? []).map((o) => o.value);
    const sofaSpec  = specialsByCategory.sofa;
    const bfSizes   = maintActiveValues(cfg?.bedframeSizes ?? FALLBACK_BEDFRAME_SIZES);
    const divan     = (cfg?.divanHeights ?? []).map((o) => o.value);
    const totalH    = (cfg?.totalHeights ?? []).map((o) => o.value);
    const gaps      = maintActiveValues(cfg?.gaps);
    const legs      = (cfg?.legHeights ?? []).map((o) => o.value);
    const specials  = specialsByCategory.bedframe;
    const matSizes  = maintActiveValues(cfg?.mattressSizes ?? FALLBACK_MATTRESS_SIZES);

    if (data.model.category === 'SOFA') {
      fillIfEmpty('compartments', sofaComps);
      fillIfEmpty('sizes',        sofaSizes);
      fillIfEmpty('leg_heights',  sofaLegs);
      fillIfEmpty('specials',     sofaSpec);
    } else if (data.model.category === 'BEDFRAME') {
      fillIfEmpty('sizes',         bfSizes);
      fillIfEmpty('divan_heights', divan);
      fillIfEmpty('total_heights', totalH);
      fillIfEmpty('gaps',          gaps);
      fillIfEmpty('leg_heights',   legs);
      fillIfEmpty('specials',      specials);
    } else if (data.model.category === 'MATTRESS') {
      fillIfEmpty('sizes', matSizes);
    }
    setAllowed(next);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.model?.id, data?.model?.updated_at, cfg, specialsByCategory]);

  /* isPending, NOT isLoading (BUG-HISTORY 2026-07-16, "打開會 error 先然後再
     loading 出來"). isLoading is (isPending && isFetching), so a pending-but-not-
     fetching query (disabled, or paused offline) fell through to the bare
     `!data?.model` guard below and painted "Model not found." before the fetch
     had run. isPending covers all three states. */
  if (isPending) return <SkeletonDetailPage />;
  if (error) {
    return (
      <div className={BANNER_ERR}>
        Failed to load model. {error instanceof Error ? error.message : 'Something went wrong.'}
      </div>
    );
  }
  if (!data?.model) return <div className="p-6 text-[14px] text-ink-secondary">Model not found.</div>;

  const model = data.model;

  const onSave = () => {
    if (!id) return;
    const code = modelCode.trim();
    if (!code) {
      notify({ title: 'Model code is required.', tone: 'error' });
      return;
    }
    updateMut.mutate({
      id,
      modelCode: code,
      branding: branding.trim() || null,
      name,
      description: description.trim() || null,
      allowedOptions: allowed,
      defaultVariants: pickDefaultVariants(model.category, defaults, allowed),
    }, {
      onSuccess: (res) => {
        const made = res.autoCreatedSkus ?? [];
        const failed = res.autoCreateFailed ?? [];
        if (failed.length > 0) {
          void notify({
            title: 'Saved, but some item codes were not created.',
            body: `${failed.join(', ')}. Use "Add codes" to create them.`,
            tone: 'error',
          });
        } else {
          void notify({
            title: 'Saved.',
            body: made.length > 0 ? `New item codes: ${made.join(', ')}.` : undefined,
          });
        }
      },
    });
  };

  const onToggleActive = () => {
    if (!id) return;
    updateMut.mutate({ id, active: !model.active });
  };

  const onDelete = async () => {
    if (!id) return;
    const skuCount = data.skus.length;
    if (!(await askConfirm({
      title: `Delete Model "${model.model_code} · ${model.name}"?`,
      body: `${skuCount} SKU(s) will keep their rows but lose the Model link.`,
      confirmLabel: 'Delete',
      danger: true,
    }))) return;
    deleteMut.mutate(id, {
      onSuccess: () => {
        if (embedded && onClose) onClose();
        else navigate('/scm/product-models');
      },
    });
  };

  const onPhotoFile = async (rawFile: File) => {
    if (!id) return;
    setPhotoError(null);
    if (!rawFile.type.startsWith('image/')) {
      setPhotoError('Pick an image file (JPG / PNG / WebP).');
      return;
    }
    setPhotoUploading(true);
    try {
      const { file } = await prepareImageForUpload(rawFile, { maxDimension: 1600, wantThumb: false });
      if (file.size > 2 * 1024 * 1024) {
        setPhotoError('Still over 2 MB after compression - use a smaller image.');
        setPhotoUploading(false);
        return;
      }
      await uploadPhotoMut.mutateAsync({ id, file });
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setPhotoUploading(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };

  const onPhotoRemove = async () => {
    if (!id) return;
    setPhotoError(null);
    try {
      await updateMut.mutateAsync({ id, photoUrl: null });
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : 'Something went wrong.');
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        back="/scm/product-models"
        beforeBack={onClose ? () => { onClose(); return false; } : undefined}
        eyebrow="Product Model"
        title={model.model_code}
        description={model.name}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <span className={styles.catPill}>{mfgCategoryLabel(model.category)}</span>
            <span className={`${styles.statusPill} ${model.active ? styles.active : styles.inactive}`}>
              {model.active ? 'ACTIVE' : 'INACTIVE'}
            </span>
          </div>
        }
        primaryAction={
          <div className="flex flex-wrap items-stretch gap-2">
            {embedded ? (
              <button type="button" className={BACK_LINK} onClick={onClose}>
                <X {...ICON} /> Close
              </button>
            ) : (
              <Link data-phone-title="" to="/scm/product-models" className={BACK_LINK}>
                <ArrowLeft {...ICON} /> Product Models
              </Link>
            )}
            <Button variant="secondary" icon={<Store {...ICON} />} onClick={() => setAssigning(true)}>
              Assign supplier
            </Button>
            <Button variant="secondary" onClick={onToggleActive}>
              {model.active ? 'Deactivate' : 'Activate'}
            </Button>
            <Button variant="danger" icon={<Trash2 {...ICON} />} onClick={onDelete}>
              Delete
            </Button>
            <Button variant="primary" icon={<Save {...ICON} />} onClick={onSave} disabled={updateMut.isPending}>
              {updateMut.isPending ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        }
      />

      {assigning && id && (
        <LazySlot resetKey={`assign-supplier:${id}`} fallback={null}>
          <AssignSupplierDialog
            modelIds={[id]}
            onClose={() => setAssigning(false)}
            onSaved={() => setAssigning(false)}
          />
        </LazySlot>
      )}

      {updateMut.isError && (
        <div className={BANNER_ERR}>
          Save failed: {updateMut.error instanceof Error ? updateMut.error.message : 'unknown'}
        </div>
      )}

      <section className={CARD}>
        <h2 className={styles.cardTitle}>Model info</h2>
        <div className={styles.fieldGrid}>
          <label className={styles.field}>
            <span className="t-eyebrow">Model code</span>
            {/* Commander 2026-05-27: "为什么不能 edit model code". Wired to
                modelCode state. A new code is saved by the server together with
                its SKUs' base_model and the combo / quick-pick rows keyed on it
                (scm.rename_model_code); it refuses a code already in use. SKU
                item codes keep the old code. */}
            <input
              type="text"
              value={modelCode}
              onChange={(e) => setModelCode(e.target.value)}
              placeholder="e.g. SF 5530 / 1005 / Lotti"
            />
          </label>
          <div className={styles.field}>
            {id ? (
              <>
                <CategorySwapSelect kind="model" id={id} category={model.category} />
                <span className={styles.cardSub} style={{ marginTop: 4 }}>
                  Changing this moves the model and all its SKUs to the new category.
                </span>
              </>
            ) : (
              <>
                <span className="t-eyebrow">Category</span>
                <input type="text" value={mfgCategoryLabel(model.category)} readOnly className={styles.readonly} />
              </>
            )}
          </div>
          <label className={styles.field}>
            <span className="t-eyebrow">Branding (optional)</span>
            <datalist id="branding-pool-model-detail">
              {sortByText(brandingPool.pool).map((b) => <option key={b} value={b} />)}
            </datalist>
            <input
              type="text"
              list="branding-pool-model-detail"
              value={branding}
              onChange={(e) => setBranding(e.target.value)}
              placeholder={
                model.category === 'SOFA' ? 'e.g. HOUZS'
                : model.category === 'BEDFRAME' ? 'usually encoded in Name; leave blank'
                : model.category === 'MATTRESS' ? 'e.g. 2990S / SEALY'
                : '—'
              }
            />
          </label>
          <label className={styles.field}>
            <span className="t-eyebrow">Name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                model.category === 'SOFA' ? 'e.g. SOFA 5530'
                : model.category === 'BEDFRAME' ? 'e.g. HILTON BEDFRAME'
                : 'e.g. SEALY MATTRESS'
              }
            />
          </label>
          <label className={`${styles.field} ${styles.fieldSpan2}`}>
            <span className="t-eyebrow">Description</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="Optional notes shown on quotations / catalogue printouts"
            />
          </label>
        </div>
      </section>

      <section className={CARD}>
        <div className={styles.photoRow}>
          {model.photo_url ? (
            <div className={styles.photoPreview}>
              <img src={resolveModelPhotoUrl(model.photo_url)} alt={`${model.model_code} photo`} />
              {photoUploading && <div className={styles.photoUploading}>Uploading…</div>}
            </div>
          ) : model.photo_in_marketing ? (
            <div className={styles.photoEmpty} style={{ cursor: 'default' }}>
              <ImageOff size={32} strokeWidth={1.5} />
              <span>No photo</span>
            </div>
          ) : (
            <button
              type="button"
              className={styles.photoEmpty}
              onClick={() => photoInputRef.current?.click()}
              disabled={photoUploading}
            >
              <ImagePlus size={32} strokeWidth={1.5} />
              <span>{photoUploading ? 'Uploading…' : 'Click to upload photo'}</span>
            </button>
          )}
          <div className={styles.photoSide}>
            <h2 className={styles.photoSideTitle}>Photo</h2>
            {model.photo_in_marketing ? (
              <p className={styles.cardSub}>Changed in Marketing View, under Product.</p>
            ) : (
              <>
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className={styles.hiddenInput}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void onPhotoFile(f);
                  }}
                />
                <div className={styles.photoActions}>
                  <Button
                    variant="secondary"
                    type="button"
                    icon={<ImagePlus {...ICON} />}
                    onClick={() => photoInputRef.current?.click()}
                    disabled={photoUploading}
                  >
                    {model.photo_url ? 'Replace photo' : 'Upload photo'}
                  </Button>
                  {model.photo_url && (
                    <Button
                      variant="danger"
                      type="button"
                      icon={<Trash2 {...ICON} />}
                      onClick={onPhotoRemove}
                      disabled={photoUploading || updateMut.isPending}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              </>
            )}
            {photoError && <div className={BANNER_ERR_SM}>{photoError}</div>}
          </div>
        </div>
      </section>

      {id && (
        <section className={CARD} style={{ padding: 0 }}>
          <ProductModelPhotoGallery modelId={id} modelName={model.name} />
        </section>
      )}

      <section className={CARD}>
        <h2 className={styles.cardTitle}>Allowed options</h2>
        <p className={styles.cardSub}>
          Every variant from the global Maintenance pool starts ticked on. Toggle
          off the ones this Model doesn't sell — only ticked variants surface
          when you "Add codes" or when the SO/PO line picker offers a variant.
          Use "All / None" beside each row to bulk-flip.
        </p>

        {model.category === 'SOFA' && (
          <SofaAllowedOptions
            allowed={allowed}
            onChange={setAllowed}
            sofaCompartments={maintActiveValues(maintenance.data?.data?.sofaCompartments ?? FALLBACK_SOFA_COMPARTMENTS)}
            sofaSizes={maintActiveValues(maintenance.data?.data?.sofaSizes ?? ['24', '26', '28', '30', '32', '35'])}
            sofaLegHeights={(maintenance.data?.data?.sofaLegHeights ?? []).map((o) => o.value)}
            sofaSpecials={specialsByCategory.sofa}
            sofaFabrics={(fabricLibQ.data ?? []).filter((f) => f.active).map((f) => f.id)}
            coloursBySeries={coloursBySeries}
          />
        )}

        {model.category === 'BEDFRAME' && (
          <BedframeAllowedOptions
            allowed={allowed}
            onChange={setAllowed}
            sizes={maintActiveValues(maintenance.data?.data?.bedframeSizes ?? FALLBACK_BEDFRAME_SIZES)}
            divanHeights={(maintenance.data?.data?.divanHeights ?? []).map((o) => o.value)}
            totalHeights={(maintenance.data?.data?.totalHeights ?? []).map((o) => o.value)}
            gaps={maintActiveValues(maintenance.data?.data?.gaps)}
            legHeights={(maintenance.data?.data?.legHeights ?? []).map((o) => o.value)}
            specials={specialsByCategory.bedframe}
          />
        )}

        {model.category === 'MATTRESS' && (
          <MattressAllowedOptions
            allowed={allowed}
            onChange={setAllowed}
            sizes={maintActiveValues(maintenance.data?.data?.mattressSizes ?? FALLBACK_MATTRESS_SIZES)}
          />
        )}

        {model.category === 'MATTRESS' && (
          <div className={styles.optGroup}>
            <div className={styles.optHead}>
              <span className="t-eyebrow">Mattress thickness (cm)</span>
            </div>
            <NumberInput
              sign="unsigned"
              decimal={false}
              value={
                typeof (allowed as { mattress_thickness_cm?: number }).mattress_thickness_cm === 'number'
                  ? (allowed as { mattress_thickness_cm: number }).mattress_thickness_cm
                  : null
              }
              onValueChange={(v) => {
                const next: AllowedOptions = { ...allowed };
                if (v == null) {
                  delete (next as { mattress_thickness_cm?: number }).mattress_thickness_cm;
                } else {
                  (next as { mattress_thickness_cm: number }).mattress_thickness_cm = v;
                }
                setAllowed(next);
              }}
              placeholder="e.g. 31 (for AKKA-FIRM)"
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 'var(--fs-14)',
                padding: 'var(--space-2) var(--space-3)',
                border: '1px solid var(--hz-c-border)',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--hz-c-surface)',
                color: 'var(--hz-c-ink)',
                width: '160px',
              }}
            />
          </div>
        )}

        <ModelDefaultVariants category={model.category} allowed={allowed} value={defaults} onChange={setDefaults} />

        {(model.category === 'ACCESSORY' || model.category === 'SERVICE') && (
          <p className={styles.cardSub}>
            No configurable options for {mfgCategoryLabel(model.category).toLowerCase()} models —
            SKU rows track everything directly.
          </p>
        )}
      </section>

      <section className={CARD}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className={styles.cardTitle}>SKU variants ({data.skus.length})</h2>
          <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
            {/* PR #87 — Commander 2026-05-26: "正常 default 都是全开的，但也
                要有一个关掉的 button". Bulk-toggle every variant in this Model
                so a discontinued line can be parked off the SO/PO picker in
                one click without losing its row / history / pricing.
                Both stay inline <Button>s (not PageHeader secondaryActions):
                their `disabled` all-on/all-off guard has no MenuItem field. */}
            {data.skus.length > 0 && (
              <>
                <Button
                  variant="secondary"
                  icon={<Power {...ICON} />}
                  disabled={statusMut.isPending || data.skus.every((s) => s.status === 'ACTIVE')}
                  onClick={() => {
                    const inactive = data.skus.filter((s) => s.status !== 'ACTIVE');
                    if (inactive.length === 0) return;
                    inactive.forEach((s) => statusMut.mutate({ id: s.id, status: 'ACTIVE' }));
                  }}
                  title="Activate every SKU under this Model"
                >
                  All on
                </Button>
                <Button
                  variant="secondary"
                  icon={<PowerOff {...ICON} />}
                  disabled={statusMut.isPending || data.skus.every((s) => s.status !== 'ACTIVE')}
                  onClick={async () => {
                    const active = data.skus.filter((s) => s.status === 'ACTIVE');
                    if (active.length === 0) return;
                    if (!(await askConfirm({
                      title: `Deactivate all ${active.length} SKU(s) under ${model.model_code}?`,
                      body: 'They stop showing on SO/PO pickers until re-activated.',
                      confirmLabel: 'Deactivate all',
                    }))) return;
                    active.forEach((s) => statusMut.mutate({ id: s.id, status: 'INACTIVE' }));
                  }}
                  title="Deactivate every SKU under this Model"
                >
                  All off
                </Button>
              </>
            )}
            <Button
              variant="secondary"
              icon={<Wand2 {...ICON} />}
              onClick={() => setAddCodesOpen(true)}
            >
              Add codes…
            </Button>
          </div>
        </div>
        <p className={styles.cardSub}>
          Each row is a separate SKU with its own code, stock, cost, and pricing.
          Open code once at the Model layer; "Generate variants" stamps out one
          SKU row per allowed-option combination so you don't open codes 20 times.
          Click an ACTIVE/INACTIVE pill to flip a single variant off the picker
          without deleting the row.
        </p>
        {data.skus.length === 0 ? (
          <p className={styles.cardSub}>
            No SKUs under this Model yet. Toggle some allowed options above, save,
            then click "Add codes…" to materialise the variants you want.
          </p>
        ) : (
          <DataTable<ModelSkuRow>
            tableId="product-model-skus"
            exportName={`${model.model_code}-skus`}
            exportXlsx
            columns={[
              { key: 'code', label: 'Code', render: (sku) => <code>{sku.code}</code>, getValue: (sku) => sku.code },
              { key: 'name', label: 'Name', render: (sku) => sku.name, getValue: (sku) => sku.name },
              { key: 'size', label: 'Size', render: (sku) => sku.size_label ?? sku.size_code ?? '—', getValue: (sku) => sku.size_label ?? sku.size_code ?? '' },
              {
                key: 'status', label: 'Status', getValue: (sku) => sku.status,
                render: (sku) => (
                  <button
                    type="button"
                    className={`${styles.statusPill} ${sku.status === 'ACTIVE' ? styles.active : styles.inactive}`}
                    style={{ cursor: 'pointer', border: '1px solid var(--hz-c-border)' }}
                    disabled={statusMut.isPending}
                    onClick={() => statusMut.mutate({ id: sku.id, status: sku.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' })}
                    title={sku.status === 'ACTIVE'
                      ? 'Click to deactivate · removes from SO/PO picker'
                      : 'Click to activate · returns to SO/PO picker'}
                  >
                    {sku.status}
                  </button>
                ),
              },
              {
                key: 'pos', label: 'POS',
                getValue: (sku) => (sku.one_shot ? (sku.pos_active === false ? 'Not in POS' : 'Active in POS') : ''),
                render: (sku) => (sku.one_shot ? (
                  sku.pos_active === false ? (
                    <button
                      type="button"
                      className={`${styles.statusPill} ${styles.inactive}`}
                      style={{ cursor: 'pointer', border: '1px solid var(--hz-c-border)' }}
                      disabled={activateOneShotMut.isPending}
                      onClick={() => activateOneShotMut.mutate({ id: sku.id })}
                      title="Activate this one-shot SKU in POS"
                    >
                      Activate
                    </button>
                  ) : (
                    <span className={`${styles.statusPill} ${styles.active}`}>Active in POS</span>
                  )
                ) : (
                  <span className={styles.statusPill}>—</span>
                )),
              },
              ...(showCost ? [{
                key: 'cost', label: 'Cost', align: 'right' as const, render: (sku: ModelSkuRow) => formatRM(sku.cost_price_sen),
                getValue: (sku: ModelSkuRow) => sku.cost_price_sen, exportValue: (sku: ModelSkuRow) => sku.cost_price_sen / 100,
                exportFormat: 'money' as const,
              }] : []),
              {
                key: 'price2', label: 'Price 2', align: 'right', render: (sku) => formatRM(sku.base_price_sen ?? 0),
                getValue: (sku) => sku.base_price_sen ?? 0, exportValue: (sku) => (sku.base_price_sen ?? 0) / 100, exportFormat: 'money',
              },
            ]}
            rows={data.skus}
            getRowKey={(sku) => sku.id}
          />
        )}
      </section>
      {addCodesOpen && id && (
        <AddCodesModal
          modelId={id}
          modelCode={model.model_code}
          modelName={model.name}
          branding={branding}
          category={model.category}
          allowed={allowed}
          mattressThicknessCm={
            typeof (allowed as { mattress_thickness_cm?: number }).mattress_thickness_cm === 'number'
              ? (allowed as { mattress_thickness_cm: number }).mattress_thickness_cm
              : null
          }
          formats={{
            bedframeCode: maintenance.data?.data?.bedframeCodeFormat,
            bedframeName: maintenance.data?.data?.bedframeNameFormat,
            sofaCode:     maintenance.data?.data?.sofaCodeFormat,
            sofaName:     maintenance.data?.data?.sofaNameFormat,
            mattressCode: maintenance.data?.data?.mattressCodeFormat,
            mattressName: maintenance.data?.data?.mattressNameFormat,
          }}
          sizeLabels={maintenance.data?.data?.sizeLabels}
          existingCodes={data.skus.map((s) => s.code)}
          onClose={() => setAddCodesOpen(false)}
        />
      )}
    </div>
  );
};



type Candidate = { code: string; name: string; size_code: string | null; size_label: string | null };

type FormatTemplates = {
  bedframeCode?: string; bedframeName?: string;
  sofaCode?:     string; sofaName?:     string;
  mattressCode?: string; mattressName?: string;
};

const DEFAULT_FORMATS = {
  bedframeCode: '{model_code}-({size})',
  bedframeName: '{branding} {model_name} BEDFRAME ({size_label}) ({dimensions})',
  sofaCode:     '{model_code}-{compartment}',
  sofaName:     'SOFA {model_name} {compartment}',
  // PR #88 — Drop the "-NF" suffix per Commander ("NF 不需要"). Was
  // '{branding_nf}{model_code} MATT ({size})' producing "HAPPI.S-NF
  // PUREZONE MATT (K)"; now just prepends "{branding} " for a plain
  // "HAPPI.S PUREZONE MATT (K)". applyFormat trims the leading space
  // when branding is blank so the empty-branding case still produces
  // a clean "{model_code} MATT (size)".
  mattressCode: '{branding} {model_code} MATT ({size})',
  mattressName: '{branding} {model_name} MATTRESS ({width}x{length}x{thickness}CM)',
} as const;

function applyFormat(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{(\w+)\}/g, (_m, k) => vars[k] ?? '').trim().toUpperCase();
}

function computeCandidates(
  category: string,
  modelCode: string,
  modelName: string,
  branding: string,
  allowed: AOpts,
  mattressThicknessCm: number | null,
  fmt: FormatTemplates,
  cfg?: { sizeLabels?: Record<string, { label?: string; dimensions?: string } | undefined> } | null,
): Candidate[] {
  if (category === 'SOFA') {
    const codeFmt = fmt.sofaCode?.trim() || DEFAULT_FORMATS.sofaCode;
    const nameFmt = fmt.sofaName?.trim() || DEFAULT_FORMATS.sofaName;
    return (allowed.compartments ?? []).map((comp) => {
      const vars = { branding, model_code: modelCode, model_name: modelName, compartment: comp };
      return {
        code:       applyFormat(codeFmt, vars),
        name:       applyFormat(nameFmt, vars),
        size_code:  null,
        size_label: null,
      };
    });
  }
  if (category === 'BEDFRAME') {
    const codeFmt = fmt.bedframeCode?.trim() || DEFAULT_FORMATS.bedframeCode;
    const nameFmt = fmt.bedframeName?.trim() || DEFAULT_FORMATS.bedframeName;
    return (allowed.sizes ?? []).map((sz) => {
      const info  = resolveSizeInfo(sz, cfg);
      const label = info.label;
      const dim   = info.dim;
      const vars = {
        branding, model_code: modelCode, model_name: modelName,
        size: sz, size_label: label, dimensions: dim,
      };
      return {
        code:       applyFormat(codeFmt, vars),
        name:       applyFormat(nameFmt, vars).replace(/\s*\(\)\s*/g, ' ').trim(),
        size_code:  sz,
        size_label: label,
      };
    });
  }
  if (category === 'MATTRESS') {
    const codeFmt = fmt.mattressCode?.trim() || DEFAULT_FORMATS.mattressCode;
    const nameFmt = fmt.mattressName?.trim() || DEFAULT_FORMATS.mattressName;
    const brandingNf = branding.trim() ? `${branding.trim()}-NF ` : '';
    return (allowed.sizes ?? []).map((sz) => {
      const info  = resolveSizeInfo(sz, cfg);
      const label = info.label;
      const vars: Record<string, string> = {
        branding, model_code: modelCode, model_name: modelName,
        branding_nf: brandingNf,
        size: sz, size_label: label,
        width:     info.w ? String(info.w) : '',
        length:    info.l ? String(info.l) : '',
        thickness: mattressThicknessCm != null ? String(mattressThicknessCm) : '',
      };
      return {
        code:       applyFormat(codeFmt, vars),
        name:       applyFormat(nameFmt, vars).replace(/\s*\(\)\s*/g, ' ').trim(),
        size_code:  sz,
        size_label: label,
      };
    });
  }
  if (isSingleSkuCategory(category)) {
    const prefix = branding.trim() ? `${branding.trim()} ` : '';
    return [{
      code:       modelCode.trim().toUpperCase(),
      name:       `${prefix}${modelName.trim() || modelCode.trim()}`.trim().toUpperCase(),
      size_code:  null,
      size_label: null,
    }];
  }
  return [];
}

function AddCodesModal({
  modelId, modelCode, modelName, branding, category, allowed, mattressThicknessCm, formats, sizeLabels, existingCodes, onClose,
}: {
  modelId: string;
  modelCode: string;
  modelName: string;
  branding: string;
  category: string;
  allowed: AOpts;
  mattressThicknessCm: number | null;
  formats: FormatTemplates;
  sizeLabels?: Record<string, { label?: string; dimensions?: string } | undefined>;
  existingCodes: string[];
  onClose: () => void;
}) {
  const generateMut = useGenerateModelSkus();
  const notify = useNotify();
  const existingSet = useMemo(() => new Set(existingCodes), [existingCodes]);
  const candidates = useMemo(
    () => computeCandidates(category, modelCode, modelName, branding, allowed, mattressThicknessCm, formats, { sizeLabels }),
    [category, modelCode, modelName, branding, allowed, mattressThicknessCm, formats, sizeLabels],
  );
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(candidates.filter((c) => !existingSet.has(c.code)).map((c) => c.code)),
  );

  const togglePick = (code: string) => {
    setPicked((prev) => {
      const n = new Set(prev);
      if (n.has(code)) n.delete(code);
      else n.add(code);
      return n;
    });
  };

  const newCount = candidates.filter((c) => !existingSet.has(c.code)).length;
  const existingCount = candidates.length - newCount;

  const submit = () => {
    if (picked.size === 0) {
      notify({ title: 'Pick at least one code to add.', tone: 'error' });
      return;
    }
    const rows = candidates
      .filter((c) => picked.has(c.code) && !existingSet.has(c.code))
      .map((c) => ({
        code:       c.code,
        name:       c.name,
        size_code:  c.size_code,
        size_label: c.size_label,
      }));
    generateMut.mutate(
      { id: modelId, rows },
      {
        onSuccess: async (res) => {
          await notify({
            title: `Added ${res.generated} code${res.generated === 1 ? '' : 's'}.`,
            body: res.skipped > 0 ? `Skipped ${res.skipped} (already existed).` : undefined,
          });
          onClose();
        },
        onError: (err) => {
          notify({ title: 'Add failed', body: err instanceof Error ? err.message : 'Something went wrong.', tone: 'error' });
        },
      },
    );
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-[min(640px,100%)] flex-col gap-3 rounded-lg border border-border bg-surface p-5 shadow-slab"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between gap-3">
          <h2 className="font-display text-[18px] font-extrabold leading-tight tracking-tight text-ink">
            Add codes to {modelCode}
          </h2>
          <button
            type="button"
            className="rounded p-1 text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink"
            onClick={onClose}
            aria-label="Close"
          >
            <X {...ICON} />
          </button>
        </header>
        <p className={styles.modalSub}>
          Tick which variants to materialise. Existing codes are greyed out — they
          stay as-is. Each new code becomes a separate SKU row with its own stock,
          cost, and pricing.
        </p>

        {candidates.length === 0 ? (
          <div className={styles.modalEmpty}>
            No allowed options set yet. Toggle some Compartments / Sizes above,
            click Save changes, then come back here.
          </div>
        ) : (
          <div className={styles.modalList}>
            {candidates.map((cand) => {
              const exists = existingSet.has(cand.code);
              const ticked = picked.has(cand.code);
              return (
                <label
                  key={cand.code}
                  className={`${styles.modalRow} ${exists ? styles.modalRowExisting : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={exists || ticked}
                    disabled={exists}
                    onChange={() => togglePick(cand.code)}
                  />
                  <code className={styles.modalCode}>{cand.code}</code>
                  <span className={styles.modalName}>{cand.name}</span>
                  {exists && <span className={styles.modalExistsPill}>EXISTS</span>}
                </label>
              );
            })}
          </div>
        )}

        <footer className="flex items-center justify-between gap-3 border-t border-border pt-2">
          <span className={styles.modalCount}>
            {existingCount} existing · {newCount} new · {picked.size} ticked
          </span>
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              onClick={submit}
              disabled={generateMut.isPending || picked.size === 0}
            >
              {generateMut.isPending ? 'Adding…' : `Add ${picked.size} code${picked.size === 1 ? '' : 's'}`}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}


const DEFAULT_LABELS: Record<string, string> = {
  seatHeight: 'Seat size', legHeight: 'Leg height', divanHeight: 'Divan height', gap: 'Gap',
};

function ModelDefaultVariants({
  category, allowed, value, onChange,
}: {
  category: string; allowed: AllowedOptions;
  value: Record<string, string>; onChange: (next: Record<string, string>) => void;
}) {
  const axes = Object.entries(MODEL_DEFAULT_AXES[category] ?? {})
    .map(([key, poolKey]) => ({ key, options: ((allowed as Record<string, unknown>)[poolKey] as string[] | undefined) ?? [] }))
    .filter((a) => a.options.length > 0);
  if (axes.length === 0) return null;
  return (
    <div className={styles.optGroup}>
      <div className={styles.optHead}>
        <span className="t-eyebrow">Default variants (pre-filled on a new SO line)</span>
      </div>
      <div className="flex flex-wrap gap-3">
        {axes.map(({ key, options }) => (
          <label key={key} className="flex flex-col gap-1 text-[12px] text-ink-secondary">
            {DEFAULT_LABELS[key] ?? key}
            <select
              className="rounded border border-border-subtle bg-surface px-2 py-1 text-[13px] text-ink"
              value={value[key] ?? ''}
              onChange={(e) => {
                const next = { ...value };
                if (e.target.value) next[key] = e.target.value;
                else delete next[key];
                onChange(next);
              }}
            >
              <option value="">No default</option>
              {options.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </label>
        ))}
      </div>
    </div>
  );
}

function ChipToggle({
  options, selected, onChange,
}: { options: string[]; selected: string[]; onChange: (next: string[]) => void }) {
  const has = (v: string) => selected.includes(v);
  const toggle = (v: string) => {
    onChange(has(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  };
  return (
    <div className={styles.chipRow}>
      {options.map((opt) => (
        <button
          key={opt}
          type="button"
          className={`${styles.chip} ${has(opt) ? styles.chipOn : ''}`}
          onClick={() => toggle(opt)}
        >
          {opt}
        </button>
      ))}
    </div>
  );
}

function BulkChipToggle({
  options, selected, onChange,
}: { options: string[]; selected: string[]; onChange: (next: string[]) => void }) {
  if (options.length === 0) return null;
  return (
    <span className={styles.optBulk}>
      <button
        type="button"
        className={styles.optBulkBtn}
        onClick={() => onChange([...options])}
        disabled={selected.length === options.length}
        title="Tick every option"
      >
        All
      </button>
      <button
        type="button"
        className={styles.optBulkBtn}
        onClick={() => onChange([])}
        disabled={selected.length === 0}
        title="Untick every option"
      >
        None
      </button>
    </span>
  );
}

function SofaAllowedOptions({
  allowed, onChange, sofaCompartments, sofaSizes, sofaLegHeights, sofaSpecials, sofaFabrics, coloursBySeries,
}: {
  allowed: AllowedOptions; onChange: (next: AllowedOptions) => void;
  sofaCompartments: string[]; sofaSizes: string[];
  sofaLegHeights: string[]; sofaSpecials: string[];
  sofaFabrics: string[];
  coloursBySeries: ReadonlyMap<string, readonly string[]>;
}) {
  return (
    <>
      <OptionGroup
        label="Compartments"
        hint="Which seat/corner shapes this Model offers · pool managed in Maintenance"
        bulk={(
          <BulkChipToggle
            options={sofaCompartments}
            selected={allowed.compartments ?? []}
            onChange={(next) => onChange({ ...allowed, compartments: next })}
          />
        )}
      >
        <ChipToggle
          options={sofaCompartments}
          selected={allowed.compartments ?? []}
          onChange={(next) => onChange({ ...allowed, compartments: next })}
        />
      </OptionGroup>
      <OptionGroup
        label="Seat sizes (inches)"
        hint="Depth-of-seat variants this Model is built in"
        bulk={(
          <BulkChipToggle
            options={sofaSizes}
            selected={allowed.sizes ?? []}
            onChange={(next) => onChange({ ...allowed, sizes: next })}
          />
        )}
      >
        <ChipToggle
          options={sofaSizes}
          selected={allowed.sizes ?? []}
          onChange={(next) => onChange({ ...allowed, sizes: next })}
        />
      </OptionGroup>
      {sofaLegHeights.length > 0 && (
        <OptionGroup
          label="Leg heights"
          hint="Subset of the global sofa leg pool"
          bulk={(
            <BulkChipToggle
              options={sofaLegHeights}
              selected={allowed.leg_heights ?? []}
              onChange={(next) => onChange({ ...allowed, leg_heights: next })}
            />
          )}
        >
          <ChipToggle
            options={sofaLegHeights}
            selected={allowed.leg_heights ?? []}
            onChange={(next) => onChange({ ...allowed, leg_heights: next })}
          />
        </OptionGroup>
      )}
      {sofaSpecials.length > 0 && (
        <OptionGroup
          label="Specials"
          hint="Recliner / storage upgrades this Model supports"
          bulk={(
            <BulkChipToggle
              options={sofaSpecials}
              selected={allowed.specials ?? []}
              onChange={(next) => onChange({ ...allowed, specials: next })}
            />
          )}
        >
          <ChipToggle
            options={sofaSpecials}
            selected={allowed.specials ?? []}
            onChange={(next) => onChange({ ...allowed, specials: next })}
          />
        </OptionGroup>
      )}
      {sofaFabrics.length > 0 && (
        <OptionGroup
          label="Fabrics (colours)"
          hint="A ticked series offers all its colours on a sales order line for this Model · none ticked = every fabric · pool managed in Fabric Library"
          bulk={(
            <BulkChipToggle
              options={sofaFabrics}
              selected={allowed.fabrics ?? []}
              onChange={(next) => onChange({ ...allowed, fabrics: next })}
            />
          )}
        >
          <FabricSeriesChips
            series={sofaFabrics}
            coloursBySeries={coloursBySeries}
            pool={allowed.fabrics ?? []}
            onChange={(next) => onChange({ ...allowed, fabrics: next })}
          />
        </OptionGroup>
      )}
    </>
  );
}

function BedframeAllowedOptions({
  allowed, onChange, sizes, divanHeights, totalHeights, gaps, legHeights, specials,
}: {
  allowed: AllowedOptions; onChange: (next: AllowedOptions) => void;
  sizes: string[]; divanHeights: string[]; totalHeights: string[]; gaps: string[];
  legHeights: string[]; specials: string[];
}) {
  return (
    <>
      <OptionGroup
        label="Sizes"
        hint="Bed sizes this Model is offered in · pool managed in Maintenance"
        bulk={(
          <BulkChipToggle
            options={sizes}
            selected={allowed.sizes ?? []}
            onChange={(next) => onChange({ ...allowed, sizes: next })}
          />
        )}
      >
        <ChipToggle
          options={sizes}
          selected={allowed.sizes ?? []}
          onChange={(next) => onChange({ ...allowed, sizes: next })}
        />
      </OptionGroup>
      {divanHeights.length > 0 && (
        <OptionGroup
          label="Divan heights"
          bulk={(
            <BulkChipToggle
              options={divanHeights}
              selected={allowed.divan_heights ?? []}
              onChange={(next) => onChange({ ...allowed, divan_heights: next })}
            />
          )}
        >
          <ChipToggle
            options={divanHeights}
            selected={allowed.divan_heights ?? []}
            onChange={(next) => onChange({ ...allowed, divan_heights: next })}
          />
        </OptionGroup>
      )}
      {totalHeights.length > 0 && (
        <OptionGroup
          label="Total heights"
          bulk={(
            <BulkChipToggle
              options={totalHeights}
              selected={allowed.total_heights ?? []}
              onChange={(next) => onChange({ ...allowed, total_heights: next })}
            />
          )}
        >
          <ChipToggle
            options={totalHeights}
            selected={allowed.total_heights ?? []}
            onChange={(next) => onChange({ ...allowed, total_heights: next })}
          />
        </OptionGroup>
      )}
      {gaps.length > 0 && (
        <OptionGroup
          label="Gaps"
          bulk={(
            <BulkChipToggle
              options={gaps}
              selected={allowed.gaps ?? []}
              onChange={(next) => onChange({ ...allowed, gaps: next })}
            />
          )}
        >
          <ChipToggle
            options={gaps}
            selected={allowed.gaps ?? []}
            onChange={(next) => onChange({ ...allowed, gaps: next })}
          />
        </OptionGroup>
      )}
      {legHeights.length > 0 && (
        <OptionGroup
          label="Leg heights"
          bulk={(
            <BulkChipToggle
              options={legHeights}
              selected={allowed.leg_heights ?? []}
              onChange={(next) => onChange({ ...allowed, leg_heights: next })}
            />
          )}
        >
          <ChipToggle
            options={legHeights}
            selected={allowed.leg_heights ?? []}
            onChange={(next) => onChange({ ...allowed, leg_heights: next })}
          />
        </OptionGroup>
      )}
      {specials.length > 0 && (
        <OptionGroup
          label="Specials"
          bulk={(
            <BulkChipToggle
              options={specials}
              selected={allowed.specials ?? []}
              onChange={(next) => onChange({ ...allowed, specials: next })}
            />
          )}
        >
          <ChipToggle
            options={specials}
            selected={allowed.specials ?? []}
            onChange={(next) => onChange({ ...allowed, specials: next })}
          />
        </OptionGroup>
      )}
    </>
  );
}

function MattressAllowedOptions({
  allowed, onChange, sizes,
}: { allowed: AllowedOptions; onChange: (next: AllowedOptions) => void; sizes: string[] }) {
  return (
    <OptionGroup
      label="Sizes"
      hint="Mattress sizes this Model is sold in · pool managed in Maintenance"
      bulk={(
        <BulkChipToggle
          options={sizes}
          selected={allowed.sizes ?? []}
          onChange={(next) => onChange({ ...allowed, sizes: next })}
        />
      )}
    >
      <ChipToggle
        options={sizes}
        selected={allowed.sizes ?? []}
        onChange={(next) => onChange({ ...allowed, sizes: next })}
      />
    </OptionGroup>
  );
}

function OptionGroup({
  label, hint, children, bulk,
}: {
  label:    string;
  hint?:    string;
  children: React.ReactNode;
  bulk?:    React.ReactNode;
}) {
  return (
    <div className={styles.optGroup}>
      <div className={styles.optHead}>
        <span className="t-eyebrow">{label}</span>
        {hint && <span className={styles.optHint}>{hint}</span>}
        {bulk}
      </div>
      {children}
    </div>
  );
}

function formatRM(sen: number | null | undefined): string {
  return fmtSen(sen);
}
