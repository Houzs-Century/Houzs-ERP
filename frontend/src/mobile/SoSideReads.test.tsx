// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => [] as string[]);
vi.mock("../vendor/scm/lib/authed-fetch", async (original) => ({
  ...(await original<typeof import("../vendor/scm/lib/authed-fetch")>()),
  authedFetch: (path: string) => { asked.push(path); return Promise.resolve({ lines: [], links: [], issues: [], requests: [], staff: [], dos: [] }); },
}));

import { ConsignmentSourceCard } from "../vendor/scm/components/ConsignmentSourceCard";
import { LoanerOutCard } from "../vendor/scm/components/LoanerCards";
import { SoSideReads } from "./SoSideReads";

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
const ORDER = "/mfg-sales-orders/HC-SO-1";

afterEach(() => { cleanup(); asked.length = 0; });

describe("SoSideReads", () => {
  it("asks for every card of the order at once", async () => {
    render(<QueryClientProvider client={client()}><SoSideReads docNo="HC-SO-1" canShare={false} /></QueryClientProvider>);
    await waitFor(() => expect(asked).toHaveLength(7));
    expect([...asked].sort()).toEqual([
      `${ORDER}/cancel-request`, `${ORDER}/consignment-source`, `${ORDER}/delivery-issues`, `${ORDER}/live-lorries`,
      `${ORDER}/loaners`, `${ORDER}/money`, `${ORDER}/payment-backdate-requests`,
    ]);
  });

  it("asks for the staff list only when the person may share the order", async () => {
    render(<QueryClientProvider client={client()}><SoSideReads docNo="HC-SO-1" canShare /></QueryClientProvider>);
    await waitFor(() => expect(asked).toHaveLength(8));
    expect(asked.filter((p) => p.startsWith("/staff"))).toHaveLength(1);
  });

  it("leaves nothing for the cards to ask again", async () => {
    const qc = client();
    const view = render(<QueryClientProvider client={qc}><SoSideReads docNo="HC-SO-1" canShare={false} /></QueryClientProvider>);
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    const before = asked.length;
    view.rerender(<QueryClientProvider client={qc}><ConsignmentSourceCard kind="so" id="HC-SO-1" /><LoanerOutCard docNo="HC-SO-1" /></QueryClientProvider>);
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(asked).toHaveLength(before);
  });
});
