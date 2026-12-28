import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const store = vi.hoisted(() => ({
  company: 1 as number | null,
  listeners: new Set<() => void>(),
  emit() {
    for (const fn of this.listeners) fn();
  },
}));

const get = vi.hoisted(() => vi.fn());

vi.mock("../../lib/activeCompany", () => ({
  subscribeActiveCompany: (fn: () => void) => {
    store.listeners.add(fn);
    return () => store.listeners.delete(fn);
  },
  getActiveCompanySnapshot: () => store.company,
}));
vi.mock("../../api/client", () => ({ api: { get } }));
vi.mock("./mail-actions", () => ({ createAddress: vi.fn(), patchAddress: vi.fn() }));
vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ user: null, can: () => false }) }));

import { useUnassignedSummary } from "./mail-unassigned";

function Probe() {
  const { data } = useUnassignedSummary(true);
  return <div>held:{data ? data.threads : "?"}</div>;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  store.company = 1;
  store.listeners.clear();
});

describe("Unassigned summary follows the active company", () => {
  it("refetches when the company selector changes, so the badge is never stale", async () => {
    get.mockImplementation(async () => ({ mailboxes: [], threads: store.company === 1 ? 282 : 0, unread: 0 }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByText("held:282")).toBeTruthy());

    act(() => {
      store.company = 2;
      store.emit();
    });

    await waitFor(() => expect(screen.getByText("held:0")).toBeTruthy());
    expect(get.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
