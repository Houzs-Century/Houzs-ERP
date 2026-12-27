import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock("../api/client", () => ({
  api: { get: apiGet, post: vi.fn(), patch: vi.fn(), del: vi.fn(), put: vi.fn(), fetchBlobUrl: vi.fn() },
}));
vi.mock("../vendor/scm/lib/authed-fetch", () => ({ authedFetch: apiGet }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 9, name: "Zoe" }, can: () => false, pageAccess: () => "none" }),
}));
vi.mock("../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("../hooks/useDialog", () => ({
  useDialog: () => ({ confirm: async () => true, prompt: async () => null, alert: async () => {} }),
}));
vi.mock("../hooks/useBranding", () => ({ useBranding: () => ({}) }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("../mobile/MobileVirtualList", () => ({
  MobileVirtualList: ({ items, renderItem }: { items: unknown[]; renderItem: (row: unknown, i: number) => ReactNode }) => (
    <div>{items.map((item, i) => <div key={i}>{renderItem(item, i)}</div>)}</div>
  ),
}));

import { UserMultiSelect } from "../components/UserMultiSelect";
import { MailThread } from "../pages/MailCenter/Thread";
import { MobileMailCenter } from "../mobile/MobileMailCenter";
import { useFabricTrackings } from "../vendor/scm/lib/fabric-queries";
import { mayReadScmArea } from "../auth/requestRights";
import type { AuthUser } from "../types";

const THREAD = {
  thread: {
    id: "t1", mailboxAddress: "sales@example.test", subject: "Quotation", counterpartyEmail: "buyer@example.test",
    counterpartyName: "Buyer", status: "open", lastMessageAt: "2026-07-20T08:00:00Z", messageCount: 0, labels: [], attachments: [], attachmentCount: 0,
  },
  messages: [],
  readers: null,
};

function wrap({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  apiGet.mockReset();
  apiGet.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/users")) throw new Error("403: You don't have permission to do that.");
    if (path === "/api/assr/people") return { people: [{ id: 12, name: "Aina", department_name: "Operations", selectable: true }] };
    if (path === "/api/mail-center/directory") {
      return {
        me: { userId: 9, name: "Zoe", email: "zoe@example.test", position: "", department: "Sales" },
        department: [],
        everyone: [{ userId: 12, name: "Aina", email: "aina@example.test", position: "", department: "" }],
      };
    }
    if (path === "/api/mail-center/threads/t1") return THREAD;
    if (path.startsWith("/api/mail-center/threads?")) {
      return { threads: [THREAD.thread], total: 1, page: 1, pageSize: 50, hasMore: false };
    }
    return [];
  });
});
afterEach(cleanup);

const asked = () => apiGet.mock.calls.map((c) => String(c[0]));

describe("people lists for someone who may not read member records", () => {
  it("the service case picker finds a colleague by name", async () => {
    render(<UserMultiSelect value={[]} onChange={vi.fn()} />, { wrapper: wrap });
    fireEvent.change(screen.getByPlaceholderText("Search people…"), { target: { value: "ai" } });
    expect(await screen.findByRole("button", { name: "Aina" })).toBeTruthy();
    expect(asked().filter((p) => p.startsWith("/api/users"))).toEqual([]);
  });

  it("the mail thread lists who a mail can be given to, the reader included", async () => {
    render(<MailThread id="t1" embedded />, { wrapper: wrap });
    expect(await screen.findByRole("option", { name: "Aina" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Zoe" })).toBeTruthy();
    expect(asked()).not.toContain("/api/users");
  });
});

describe("the phone mail thread", () => {
  it("lists who a mail can be given to", async () => {
    render(<MobileMailCenter initialOpenId={null} />, { wrapper: wrap });
    fireEvent.click(await screen.findByText("Quotation"));
    expect(await screen.findByRole("option", { name: "Aina" })).toBeTruthy();
    expect(asked()).not.toContain("/api/users");
  });
});

describe("Supply Chain reads", () => {
  it("the fabric list is not asked for by someone outside Supply Chain", async () => {
    const { result } = renderHook(() => useFabricTrackings(), { wrapper: wrap });
    await waitFor(() => expect(result.current.fetchStatus).toBe("idle"));
    expect(asked()).toEqual([]);
  });

  it("an SCM umbrella holder passes until the matrix decides the area", () => {
    const can = (p: string) => p === "scm.access";
    const member = (scm_l2_configured: boolean) => ({ id: 1, scm_l2_configured }) as AuthUser;
    const read = (configured: boolean, level: "none" | "view") =>
      mayReadScmArea(member(configured), can, () => level, "scm.procurement.products");
    expect(read(false, "none")).toBe(true);
    expect(read(true, "none")).toBe(false);
    expect(read(true, "view")).toBe(true);
  });
});
