import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

const world = vi.hoisted(() => ({
  one: { data: undefined as unknown, isPending: false, error: null },
  all: { data: [] as unknown[], isLoading: false, error: null },
  none: { data: [] as unknown[] },
}));

vi.mock('../../vendor/scm/lib/product-models-queries', () => {
  const mut = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });
  return {
    useProductModel: () => world.one,
    useProductModels: () => world.all,
    useUpdateProductModel: mut, useDeleteProductModel: mut, useCreateProductModel: mut, useGenerateModelSkus: mut, useActivateOneShot: mut,
    useUploadProductModelPhoto: mut, useDeleteProductModelPhoto: mut, useBrandingPool: () => ({ pool: [] }),
  };
});
vi.mock('../../vendor/scm/lib/mfg-products-queries', async (orig) => ({
  ...(await orig<object>()),
  useMaintenanceConfig: () => ({ data: undefined }), useUpdateMfgProductStatus: () => ({ mutate: vi.fn(), isPending: false }), useSpecialAddons: () => world.none, useMfgProducts: () => world.none,
}));
vi.mock('../../vendor/scm/lib/queries', async (orig) => ({ ...(await orig<object>()), useFabricLibrary: () => world.none }));
vi.mock('../../vendor/scm/lib/fabric-queries', async (orig) => ({ ...(await orig<object>()), useFabricColoursActive: () => world.none }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../../vendor/scm/components/ConfirmDialog', () => ({ useConfirm: () => async () => true }));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));
vi.mock('../../components/DataTable', () => ({ DataTable: () => null }));
vi.mock('../../components/scm-v2/PhotoGallery', () => ({ PhotoGallery: () => null }));
vi.mock('../../vendor/scm/components/CategorySwapSelect', () => ({ CategorySwapSelect: () => null }));
type Col = { key: string; accessor: (m: unknown) => ReactNode };
vi.mock('../../components/DataGridCompat', () => ({ DataGridCompat: ({ rows, columns }: { rows: unknown[]; columns: Col[] }) => <div>{rows.map((r, i) => <div key={i}>{columns.find((c) => c.key === 'photo')!.accessor(r)}</div>)}</div> }));

const { ProductModelDetail } = await import('./ProductModelDetail');
const { ProductModels } = await import('./ProductModels');

const draw = (page: ReactNode, inMarketing: boolean, photo: string | null = '/product-models/M1/photo/a.jpg') => {
  const model = {
    id: 'M1', model_code: 'KABBIN', name: 'Kabbin', category: 'SOFA', active: true, photo_url: photo, photo_in_marketing: inMarketing,
    branding: null, description: null, allowed_options: {}, default_variants: null, sku_count: 1, active_sku_count: 1,
  };
  world.one = { ...world.one, data: { model, skus: [] } };
  world.all = { ...world.all, data: [model] };
  return render(<MemoryRouter>{page}</MemoryRouter>);
};

describe('a 2990 product photo comes from Marketing View', () => {
  it('a model shows it and says where it is changed, and offers no upload and no removal', () => {
    draw(<ProductModelDetail modelId="M1" onClose={() => undefined} />, true);
    expect(screen.getByAltText('KABBIN photo')).toBeInTheDocument();
    expect(screen.getByText('Changed in Marketing View, under Product.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /photo|^Remove$/i })).toBeNull();
  });

  it('a model without one says so', () => {
    draw(<ProductModelDetail modelId="M1" onClose={() => undefined} />, true, null);
    expect(screen.getByText('No photo')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /upload photo/i })).toBeNull();
  });

  it('a model of Houzs is changed here as ever', () => {
    draw(<ProductModelDetail modelId="M1" onClose={() => undefined} />, false);
    expect(screen.getByRole('button', { name: 'Replace photo' })).toBeInTheDocument();
    expect(screen.queryByText('Changed in Marketing View, under Product.')).toBeNull();
  });

  it('in the list it is a picture, not a button', () => {
    const { unmount } = draw(<ProductModels />, true);
    expect(screen.getByRole('img', { name: 'KABBIN photo' })).toHaveAttribute('title', 'Changed in Marketing View');
    expect(screen.queryByTitle(/Click to/)).toBeNull();
    unmount();
    draw(<ProductModels />, false);
    expect(screen.getByTitle(/Click to replace/)).toBeInTheDocument();
  });
});
