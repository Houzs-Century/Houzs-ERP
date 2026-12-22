import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ detail: {} as Record<string, unknown>, ask: vi.fn(async (_q: unknown) => false) }));

vi.mock("../vendor/scm/lib/authed-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../vendor/scm/lib/authed-fetch")>()),
  authedFetch: vi.fn(async (path: string) => (/^\/(sales-invoices|delivery-returns)\/[^/?]+$/.test(path) ? h.detail : {})),
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u-1", role: "admin", permissions: ["*"] }, can: () => true, pageAccess: () => "edit" }),
}));
vi.mock("../hooks/useStaffLookup", () => ({ useStaffLookup: () => ({ nameOf: () => "" }) }));
vi.mock("../vendor/scm/components/FlowDocFilesCard", () => ({ FlowDocFilesCard: () => null }));
vi.mock("../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => vi.fn() }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => h.ask }));
vi.mock("../vendor/scm/components/PromptDialog", () => ({ usePrompt: () => vi.fn() }));
vi.mock("./MobileRelationshipMap", () => ({ MobileRelationshipMap: () => null }));

import { MobileModuleDetail } from "./MobileModuleDetail";
import { siCancelPrompt } from "../vendor/scm/lib/sales-invoice-cancel";

const open = (moduleKey: "sales-invoices" | "delivery-returns", id: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><MobileModuleDetail moduleKey={moduleKey} row={{ id }} title="Document" onBack={() => {}} /></MemoryRouter>
  </QueryClientProvider>,
);

afterEach(() => { cleanup(); h.ask.mockClear(); });

describe("the phone says what the automatic documents did, and what a cancel means for them", () => {
  it("cancelling an invoice asks in the desktop's words", async () => {
    h.detail = { salesInvoice: { id: "si-1", invoice_number: "HC-SI-2612-001", status: "SENT", invoice_date: "2026-12-16", total_sen: 0, paid_sen: 0 }, items: [] };
    open("sales-invoices", "si-1");
    await screen.findAllByText("HC-SI-2612-001");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(h.ask).toHaveBeenCalledWith(expect.objectContaining(siCancelPrompt("HC-SI-2612-001"))));
  });

  it("an invoice marks the free gift that is not delivered yet, and only that line", async () => {
    h.detail = {
      salesInvoice: { id: "si-2", invoice_number: "HC-SI-2612-002", status: "SENT", invoice_date: "2026-12-16", total_sen: 300_000, paid_sen: 0 },
      items: [
        { id: "l-1", item_code: "MAT-Q", qty: 1, unit_price_sen: 300_000, line_total_sen: 300_000, to_follow: false },
        { id: "l-2", item_code: "PILLOW-L", qty: 2, unit_price_sen: 0, line_total_sen: 0, to_follow: true },
      ],
    };
    open("sales-invoices", "si-2");
    expect(await screen.findAllByText("To follow")).toHaveLength(1);
  });

  it("a delivery return says its cancelled credit note is not raised again", async () => {
    h.detail = {
      deliveryReturn: {
        id: "dr-1", return_number: "HC-DR-2612-001", status: "RECEIVED", return_date: "2026-12-16", local_total_sen: 0,
        credit_note_state: "AWAITING", credit_notes_cancelled: ["HC-CN-2612-001"],
      },
      items: [],
    };
    open("delivery-returns", "dr-1");
    expect(await screen.findByText("Awaiting credit note. HC-CN-2612-001 was cancelled, so the system raises no new one by itself.")).toBeTruthy();
  });
});
