import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "../vendor/scm/components/ConfirmDialog";
import { NotifyProvider } from "../vendor/scm/components/NotifyDialog";
import { PromptProvider } from "../vendor/scm/components/PromptDialog";
import { writeAuthToken } from "../lib/authToken";
import { MobileSODetail } from "./MobileSODetail";

vi.unmock("../vendor/scm/lib/product-categories-store");

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 2, name: "Store Reviewer", role_name: "Store Review" },
    can: () => false,
    canAny: () => false,
    pageAccess: (key: string) => (key === "scm.sales.orders" ? "view" : "none"),
  }),
}));

const gate = readFileSync(resolve(__dirname, "../../../backend/src/services/storeReviewGate.ts"), "utf8");
const list = gate.slice(gate.indexOf("STORE_REVIEW_ALLOWED"), gate.indexOf("];", gate.indexOf("STORE_REVIEW_ALLOWED")));
const allowed = [...list.matchAll(/"(GET|POST|PATCH) (\/api\/[^"]+)"/g)].map(([, method, path]) => ({
  method,
  re: new RegExp(`^${path!.replace(/:num/g, "\\d+").replace(/:[A-Za-z]+/g, "[^/]+")}$`),
}));

const order = {
  doc_no: "DEMO-SO-1", so_date: "2026-12-01", debtor_name: "Demo Customer", status: "CONFIRMED",
  address1: "1 Example Street", city: "Demo Town", currency: "MYR", line_count: 1,
  customer_delivery_date: "2026-12-01",
};
const line = {
  id: "demo-line", doc_no: "DEMO-SO-1", line_no: 0, item_code: "DEMO-ITEM-1", item_group: "accessory",
  description: "Demo Cushion", qty: 1,
};

const calls: { call: string; status: number }[] = [];

function server(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(String(input instanceof Request ? input.url : input), "https://erp.test");
  const method = (init?.method ?? "GET").toUpperCase();
  const ok = allowed.some((a) => a.method === method && a.re.test(url.pathname));
  calls.push({ call: `${method} ${url.pathname}`, status: ok ? 200 : 403 });
  const body = !ok
    ? { error: "The demo account cannot open or change this.", code: "store_review_scope" }
    : url.pathname.endsWith("/DEMO-SO-1")
      ? { salesOrder: order, items: [line] }
      : url.pathname.endsWith("/DEMO-SO-1/payments")
        ? { payments: [] }
        : {};
  return Promise.resolve(new Response(JSON.stringify(body), { status: ok ? 200 : 403, headers: { "content-type": "application/json" } }));
}

const pdfs: Blob[] = [];

async function openPdfDialog() {
  calls.length = 0;
  pdfs.length = 0;
  vi.stubGlobal("fetch", vi.fn(server));
  URL.createObjectURL = vi.fn((b: Blob | MediaSource) => (pdfs.push(b as Blob), `blob:test/${pdfs.length}`));
  URL.revokeObjectURL = vi.fn();
  writeAuthToken("review-token", false);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <NotifyProvider><ConfirmProvider><PromptProvider>
          <MobileSODetail docNo="DEMO-SO-1" onBack={() => {}} onAddLine={null} />
        </PromptProvider></ConfirmProvider></NotifyProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "PDF" }));
  await waitFor(() => expect(calls.some((c) => c.call.endsWith("/payments"))).toBe(true));
}

const isPdf = async (b: Blob) => expect(await new Promise<string>((done) => {
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result));
  reader.readAsText(b.slice(0, 5));
})).toBe("%PDF-");
const refused = () => [...new Set(calls.filter((c) => c.status === 403).map((c) => c.call))];

afterEach(() => vi.unstubAllGlobals());

describe("the review account opens DEMO-SO-1's PDF on the phone", () => {
  it("reads the gate's list", () => {
    expect(allowed.length).toBeGreaterThan(40);
  });

  it("downloads it, with the product category list refused", async () => {
    const named: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      named.push(this.download);
    });
    await openPdfDialog();
    fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
    await waitFor(() => expect(named).toEqual(["DEMO-SO-1-Demo Customer.pdf"]), { timeout: 10000 });
    await isPdf(pdfs[0]!);
    click.mockRestore();
    expect(refused()).toContain("GET /api/scm/mfg-products/categories");
  });

  it("shows it in the viewer, from the file in memory when the server will not park it", async () => {
    await openPdfDialog();
    fireEvent.click(screen.getByRole("button", { name: "View full PDF" }));
    await waitFor(() => expect(document.querySelector("iframe")?.getAttribute("src")).toMatch(/^blob:test\//), { timeout: 10000 });
    await isPdf(pdfs[0]!);
    expect(refused()).toContain("POST /api/print-preview");
  });
});
