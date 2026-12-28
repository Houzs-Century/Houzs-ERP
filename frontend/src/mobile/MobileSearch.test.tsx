import { fireEvent, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";


type Hit = { link?: string;
  type: string;
  id: string;
  title: string;
  subtitle: string;
  date: string;
  status?: string;
};

const { searchResult } = vi.hoisted(() => ({
  searchResult: {
    current: {
      term: "",
      hits: [] as Hit[],
      loading: false,
      error: null as unknown,
      degradedNotice: null as string | null,
    },
  },
}));

vi.mock("../lib/globalSearch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/globalSearch")>()),
  GLOBAL_SEARCH_MIN_LENGTH: 2,
  useGlobalSearchResults: () => searchResult.current,
}));

import { MobileSearch } from "./MobileSearch";

afterEach(cleanup);

function hit(type: string, id: string, title: string): Hit {
  return { type, id, title, subtitle: "Acme Sdn Bhd", date: "2026-08-14", link: `/page/${id}` };
}

function show(hits: Hit[], term = "DO-2607") {
  searchResult.current = { term, hits, loading: false, error: null, degradedNotice: null };
  render(<MobileSearch onBack={() => {}} onNavigate={() => {}} />);
}

function title(docNo: string): HTMLElement {
  return screen.getByText((_t, el) => {
    if (!el || el.tagName !== "SPAN") return false;
    return el.textContent === docNo;
  });
}
function queryTitle(docNo: string): HTMLElement | null {
  return screen.queryByText((_t, el) => {
    if (!el || el.tagName !== "SPAN") return false;
    return el.textContent === docNo;
  });
}

describe("MobileSearch accounts for every hit", () => {
  it("renders SCM documents with no phone screen instead of dropping them", () => {
    show([
      hit("delivery_order", "DO-2607-005", "DO-2607-005"),
      hit("grn", "GRN-2607-001", "GRN-2607-001"),
    ]);

    expect(title("DO-2607-005")).toBeTruthy();
    expect(title("GRN-2607-001")).toBeTruthy();
    expect(title("DO-2607-005").closest("button")).not.toBeNull();
  });

  it("never renders an empty screen when the server returned hits", () => {
    show([hit("sales_invoice", "SI-2608-011", "SI-2608-011")]);

    const body = String(document.body.textContent);
    expect(body).toContain("SI-2608-011");
    expect(body.trim().length).toBeGreaterThan(0);
  });

  it("opens the computer page for a hit the phone has no screen for", () => {
    const onNavigate = vi.fn();
    searchResult.current = {
      term: "DO-2607",
      hits: [hit("delivery_order", "DO-2607-005", "DO-2607-005")],
      loading: false,
      error: null,
      degradedNotice: null,
    };
    render(<MobileSearch onBack={() => {}} onNavigate={onNavigate} />);

    fireEvent.click(queryTitle("DO-2607-005")!.closest("button")!);
    expect(onNavigate).toHaveBeenCalledWith({ kind: "page", to: "/page/DO-2607-005" });
  });

  it("still shows the honest empty state when there are genuinely no hits", () => {
    show([], "zzzz");
    expect(screen.getByText(/No matches for "zzzz"/)).toBeTruthy();
  });

  it("keeps routing the five types the phone does own", () => {
    const onNavigate = vi.fn();
    searchResult.current = {
      term: "SO-2608",
      hits: [hit("sales_order", "SO-2608-001", "SO-2608-001")],
      loading: false,
      error: null,
      degradedNotice: null,
    };
    render(<MobileSearch onBack={() => {}} onNavigate={onNavigate} />);
    const card = title("SO-2608-001").closest("button");
    expect(card).toBeTruthy();
    card!.click();
    expect(onNavigate).toHaveBeenCalledWith({ kind: "sales_order", docNo: "SO-2608-001" });
  });
});

describe("the finance and master sources (2026-11-10)", () => {
  beforeAll(async () => {
    const { loadSearchStatusVocabulary } = await import("../lib/globalSearch");
    await loadSearchStatusVocabulary();
  });

  it("lists each as a tap with its status in the list's own words", () => {
    show([
      { ...hit("payment_voucher", "p1", "PV-2611-001"), status: "POSTED" },
      { ...hit("credit_note", "n1", "CN-2611-001"), status: "DRAFT" },
      { ...hit("supplier", "s1", "OHANA · Ohana Furniture"), status: "ACTIVE" },
      hit("receipt", "r1", "RCT-001"),
      hit("delivery_return", "x1", "DR-001"),
      hit("customer", "d1", "OD-001 · Tan"),
    ], "tan");
    for (const t of ["PV-2611-001", "CN-2611-001", "OHANA · Ohana Furniture", "RCT-001", "DR-001", "OD-001 · Tan"]) {
      expect(title(t).closest("button"), t).not.toBeNull();
    }
    expect(screen.queryByText("Open on desktop")).toBeNull();
    expect(screen.getByText("Approved")).toBeTruthy();
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.getByText("Payment Vouchers")).toBeTruthy();
    expect(screen.getByText("Customers")).toBeTruthy();
  });
});

