import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  authed: vi.fn(async (_path: string, _init?: unknown): Promise<unknown> => ({})),
  aoa: [] as unknown[][],
  written: [] as string[],
  notify: vi.fn(async (..._a: unknown[]) => {}),
  rows: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../vendor/scm/lib/authed-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../vendor/scm/lib/authed-fetch")>()),
  authedFetch: h.authed,
}));
vi.mock("../../lib/xlsx-runtime", () => ({
  utils: {
    aoa_to_sheet: (aoa: unknown[][]) => { h.aoa = aoa; return {}; },
    encode_cell: ({ r, c }: { r: number; c: number }) => `${c}:${r}`,
    book_new: () => ({}),
    book_append_sheet: () => {},
  },
  writeFileXLSX: (_wb: unknown, name: string) => { h.written.push(name); },
}));
vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ can: () => true, pageAccess: () => "edit" }) }));
vi.mock("../../vendor/scm/lib/purchase-invoice-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../vendor/scm/lib/purchase-invoice-queries")>()),
  usePurchaseInvoicesPaged: () => ({
    data: { purchaseInvoices: h.rows, total: 2, page: 0, pageSize: 1, statusCounts: { all: 2, draft: 0, posted: 2, partial: 0, paid: 0, cancelled: 0, on_hold: 0 } },
    isLoading: false,
    isFetching: false,
    isPlaceholderData: false,
    error: null,
  }),
  useEnrichedPiListRows: (rows: unknown[]) => ({ rows, mrp: { meta: null, refresh: () => {}, refreshing: false } }),
  usePurchaseInvoiceDetail: () => ({ data: undefined, isLoading: false, error: null }),
  useCancelPurchaseInvoice: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePostPurchaseInvoice: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("../../vendor/scm/lib/pi-list-po-price", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../vendor/scm/lib/pi-list-po-price")>()),
  usePiListPoPriceMap: () => new Map(),
}));
vi.mock("../../vendor/scm/lib/flow-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../vendor/scm/lib/flow-queries")>()),
  usePoSoCoverage: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("./use-hold-action", () => ({ useHoldAction: () => ({ hold: vi.fn(), release: vi.fn(), dialog: null }) }));
vi.mock("../../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => h.notify }));
vi.mock("../../vendor/scm/components/ChoiceDialog", () => ({ useChoice: () => vi.fn() }));
vi.mock("../../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("../../components/scm-v2/PrintChainProvider", () => ({ usePrintDocument: () => vi.fn() }));
vi.mock("../../hooks/useBranding", () => ({
  useBranding: () => ({ companyName: "HOUZS CENTURY SDN BHD", companyCode: "HOUZS" }),
}));

import { PurchaseInvoicesListV2 } from "./PurchaseInvoicesListV2";
import { ToastProvider } from "../../hooks/useToast";
import { CONVERT_LINKS, transferFromLabel } from "../../lib/convertScope";
import newPiSrc from "./PurchaseInvoiceNew.tsx?raw";

const Probe = () => <div data-testid="probe">{useLocation().pathname}</div>;

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/scm/purchase-invoices"]}>
        <ToastProvider>
          <Routes>
            <Route path="/scm/purchase-invoices" element={<PurchaseInvoicesListV2 />} />
            <Route path="*" element={<Probe />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

afterEach(cleanup);

describe("Purchase Invoices list: Transfer from Consignment Receive", () => {
  it("the desktop header button opens the PC Receive picker", () => {
    mount();
    const btn = screen.getByTestId("pi-from-pcr");
    expect(btn.textContent).toContain(transferFromLabel("pcr"));
    fireEvent.click(btn);
    expect(screen.getByTestId("probe").textContent).toBe(CONVERT_LINKS.pcrToPi.path);
  });

  it("the phone header button opens the same picker", () => {
    mount();
    fireEvent.click(screen.getByTestId("pi-from-pcr-mobile"));
    expect(screen.getByTestId("probe").textContent).toBe(CONVERT_LINKS.pcrToPi.path);
  });

  it("the New split menu offers New from Consignment Receive next to New from GRN", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { expanded: false, name: "" }));
    fireEvent.click(screen.getByText("New from Consignment Receive"));
    expect(screen.getByTestId("probe").textContent).toBe(CONVERT_LINKS.pcrToPi.path);
  });
});

describe("New Purchase Invoice page: Transfer from Consignment Receive", () => {
  it("a blank invoice offers the PC Receive picker next to the GRN one", () => {
    const header = newPiSrc.slice(newPiSrc.indexOf("<PageHeader back"), newPiSrc.indexOf("<X {...ICON} /> Cancel"));
    expect(header).toContain("navigate(CONVERT_LINKS.pcrToPi.path)");
    expect(header).toContain("transferFromLabel('pcr')");
    expect(header.indexOf("transferFromLabel('grn')")).toBeLessThan(header.indexOf("transferFromLabel('pcr')"));
  });
});
