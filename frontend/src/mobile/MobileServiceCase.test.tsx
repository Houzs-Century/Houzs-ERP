import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";


const { apiGet, apiPost, apiPatch, apiDel, authUser, choose } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiDel: vi.fn(),
  choose: vi.fn(async () => null),
  authUser: {
    current: { id: 9, name: "Zoe", position_name: "Operation Executive" } as {
      id: number;
      name: string;
      position_name: string;
    },
  },
}));

vi.mock("../components/keptAnswers/KeptAnswersPanel", () => ({ KeptAnswersPanel: () => null }));
vi.mock("../api/client", () => ({
  api: { get: apiGet, post: apiPost, patch: apiPatch, del: apiDel, put: vi.fn(), fetchBlobUrl: vi.fn() },
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: authUser.current, can: () => true, pageAccess: {} }),
}));
vi.mock("../auth/salesAccess", () => ({
  isSalesStaff: () => false,
  isSalesNonDirector: () => false,
}));
vi.mock("../auth/capabilities", () => ({ capability: () => true }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => async () => {} }));
vi.mock("../vendor/scm/components/ChoiceDialog", () => ({ useChoice: () => choose }));
vi.mock("../lib/assrAttachmentUpload", () => ({ uploadAssrAttachment: vi.fn() }));
vi.mock("../lib/imagePipeline", () => ({ loadThumbFirst: vi.fn() }));
type Row = { id?: number | string };
vi.mock("./MobileVirtualList", () => ({
  MobileVirtualList: ({
    items,
    renderItem,
  }: {
    items: Row[];
    renderItem: (row: Row, index: number) => unknown;
  }) => (
    <div>
      {items.map((it, i) => (
        <div key={it.id ?? i}>{renderItem(it, i) as React.ReactNode}</div>
      ))}
    </div>
  ),
}));

import { MobileServiceCase } from "./MobileServiceCase";

const body = (call: unknown[] | undefined): Record<string, unknown> =>
  (call?.[1] ?? {}) as Record<string, unknown>;

const CASE_ROW = {
  id: 41,
  assr_no: "ASSR-2608-004",
  doc_no: "SO-2608-001",
  customer_name: "Acme Sdn Bhd",
  complaint_issue: "Bedframe joint cracked",
  issue_category: "Damage",
  service_category: "Bedframe",
  stage: "new",
  status: "open",
  priority: "normal",
  created_at: "2026-08-14T02:00:00Z",
  complained_date: "2026-08-14",
};

const PRODUCT_CATEGORIES = [
  { id: 1, slug: "mattress", name: "Mattress", sort_order: 1, active: 1 },
  { id: 2, slug: "bedframe", name: "Bedframe", sort_order: 2, active: 1 },
  { id: 3, slug: "sofa", name: "Sofa", sort_order: 3, active: 1 },
];

let detailExtra: Record<string, unknown> = {};
let caseExtra: Record<string, unknown> = {};

function mount(startNew: boolean, opened: { id: number; backLabel: string } | null = null, onBack: () => void = () => {}) {
  apiGet.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/assr/lookups/product-categories")) return { data: PRODUCT_CATEGORIES };
    if (url.startsWith("/api/assr/lookups/issue-categories")) {
      return { data: [{ id: 1, slug: "damage", name: "Damage", sort_order: 1, active: 1 }] };
    }
    if (url.startsWith("/api/assr/lookups/")) return { data: [] };
    if (url.startsWith("/api/assr/lookup-items/")) return { items: [] };
    if (url.startsWith("/api/assr/so-cases/")) return { cases: [] };
    if (url.startsWith("/api/assr/search-so")) {
      return { results: [{ doc_no: "SO-2608-001", debtor_name: "Acme Sdn Bhd", case_count: 0 }] };
    }
    if (url.startsWith("/api/assr/41")) {
      return {
        case: { ...CASE_ROW, ...caseExtra },
        items: [],
        attachments: [],
        activity: [],
        logistics: null,
        related_pos: [],
        stage_history: [],
        service_categories: ["Bedframe"],
        ...detailExtra,
      };
    }
    if (url.startsWith("/api/assr?")) {
      return { data: [CASE_ROW], page: 1, per_page: 20, total: 1 };
    }
    if (url === "/api/assr/people") return { people: [{ id: 12, name: "Aina", department_name: "Operations", selectable: true }] };
    if (url.startsWith("/api/users")) throw new Error("403");
    return {};
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MobileServiceCase onBack={onBack} startNew={startNew} opened={opened} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  apiGet.mockReset();
  apiPost.mockReset();
  apiPatch.mockReset();
  apiDel.mockReset();
  apiPost.mockResolvedValue({ id: 99, assr_no: "ASSR-2608-005" });
  apiPatch.mockResolvedValue({ ok: true });
  detailExtra = {};
  caseExtra = {};
});
afterEach(cleanup);

async function fillIntake() {
  fireEvent.change(screen.getByPlaceholderText(/SO #/i), { target: { value: "SO-2608" } });
  await waitFor(() => expect(screen.getByText("SO-2608-001")).toBeTruthy());
  await act(async () => {
    fireEvent.click(screen.getByText("SO-2608-001"));
  });
  fireEvent.change(screen.getByPlaceholderText(/Describe the issue/i), {
    target: { value: "Bedframe joint cracked" },
  });
  await waitFor(() => expect(screen.getByRole("option", { name: "Damage" })).toBeTruthy());
  fireEvent.change(screen.getByLabelText(/Issue category/i), { target: { value: "Damage" } });
}

describe("MobileServiceCase intake carries the survey address", () => {
  it("offers a customer email field on the phone's intake sheet", async () => {
    mount(true);
    await waitFor(() => expect(screen.getByText(/Issue description/)).toBeTruthy());
    expect(screen.getByLabelText(/Customer email/i)).toBeTruthy();
  });

  it("sends customer_email in the create payload", async () => {
    mount(true);
    await waitFor(() => expect(screen.getByText(/Issue description/)).toBeTruthy());

    await fillIntake();
    fireEvent.change(screen.getByLabelText(/Customer email/i), {
      target: { value: "ops@acme.test" },
    });

    await act(async () => {
      fireEvent.click(screen.getByText(/Create service case/i));
    });

    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    const call = apiPost.mock.calls.find((c) => c[0] === "/api/assr");
    expect(call).toBeTruthy();
    expect(body(call).customer_email).toBe("ops@acme.test");
  });

  it("sends null rather than an empty string when no email was given", async () => {
    mount(true);
    await waitFor(() => expect(screen.getByText(/Issue description/)).toBeTruthy());
    await fillIntake();

    await act(async () => {
      fireEvent.click(screen.getByText(/Create service case/i));
    });

    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    const call = apiPost.mock.calls.find((c) => c[0] === "/api/assr");
    expect(body(call).customer_email).toBeNull();
  });
});

async function openProductInfoEditor() {
  mount(false);
  await waitFor(() => expect(screen.getByText("ASSR-2608-004")).toBeTruthy());
  fireEvent.click(screen.getByText("ASSR-2608-004"));
  await waitFor(() => expect(screen.getAllByText("Product info").length).toBeGreaterThan(0));
  const panel = screen.getAllByText("Product info")[0].closest("details");
  expect(panel).toBeTruthy();
  const edit = Array.from(panel!.querySelectorAll("span")).find(
    (el) => el.textContent === "Edit",
  );
  expect(edit).toBeTruthy();
  await act(async () => {
    fireEvent.click(edit!);
  });
  return panel!;
}

describe("MobileServiceCase opened on one case from another screen", () => {
  it("Back names that screen and returns to it, not to the case list", async () => {
    caseExtra = { opened_from: "HC-DO-000100" };
    const onBack = vi.fn();
    mount(false, { id: 41, backLabel: "Delivery Problems" }, onBack);
    expect(await screen.findByText("Opened from HC-DO-000100")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Cases/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Delivery Problems/ }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("a case opened from the list still goes back to the list", async () => {
    mount(false);
    fireEvent.click(await screen.findByText("ASSR-2608-004"));
    fireEvent.click(await screen.findByRole("button", { name: /Cases/ }));
    expect(await screen.findByText("ASSR-2608-004")).toBeTruthy();
    expect(screen.queryByText(/Opened from/)).toBeNull();
  });
});

describe("MobileServiceCase product category is the maintained list, not free text", () => {
  it("reads the same lookup desktop reads", async () => {
    await openProductInfoEditor();
    await waitFor(() =>
      expect(
        apiGet.mock.calls.some((c) => String(c[0]).includes("/api/assr/lookups/product-categories")),
      ).toBe(true),
    );
  });

  it("offers the lookup's names as chips, not a text box", async () => {
    await openProductInfoEditor();
    await waitFor(() => expect(screen.getByText("Mattress")).toBeTruthy());
    expect(screen.getByText("Sofa")).toBeTruthy();
    const bedframe = screen.getByText("Bedframe").closest("button");
    expect(bedframe).toBeTruthy();
    expect(bedframe!.getAttribute("aria-pressed")).toBe("true");
  });

  it("PATCHes service_category as an ARRAY, exactly like desktop", async () => {
    await openProductInfoEditor();
    await waitFor(() => expect(screen.getByText("Mattress")).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByText("Mattress"));
    });
    await act(async () => {
      fireEvent.click(screen.getAllByText("Save")[0]);
    });

    await waitFor(() => expect(apiPatch).toHaveBeenCalled());
    const call = apiPatch.mock.calls.find(
      (c) => String(c[0]).includes("/api/assr/41") && body(c).service_category !== undefined,
    );
    expect(call).toBeTruthy();
    const sent = body(call).service_category;
    expect(Array.isArray(sent)).toBe(true);
    expect(sent).toEqual(["Bedframe", "Mattress"]);
  });
});

async function openCase() {
  mount(false);
  await waitFor(() => expect(screen.getByText("ASSR-2608-004")).toBeTruthy());
  fireEvent.click(screen.getByText("ASSR-2608-004"));
  await waitFor(() => expect(screen.getAllByText("Product info").length).toBeGreaterThan(0));
}

describe("MobileServiceCase: one place for the supplier's instruction (BUG-92)", () => {
  const ITEM = { id: 7, item_code: "BF-01", item_description: "Bedframe", qty: 1, qty_carton: 1, supplier_remark: "Trip 1 note" };
  const trip = (reason: string | null) => ({ id: 3, round_no: 2, ref_no: "SVC-RTN-2610-0002", pickup_at: null, returned_at: null, qc_result: null, creditor_code: null, reason, note: null });
  const HINT = /Use \+ Add Supplier Return and type the new Reason there/;

  it("drops the item Supplier remark once the case has a return", async () => {
    detailExtra = { items: [ITEM], supplier_returns: [trip("Leg loose")] };
    await openCase();
    await waitFor(() => expect(screen.getByText(HINT)).toBeTruthy());
    expect(screen.queryByDisplayValue("Trip 1 note")).toBeNull();
  });

  it("drops it even before the Reason is filled, so there is only one place to type", async () => {
    detailExtra = { items: [ITEM], supplier_returns: [trip(null)] };
    await openCase();
    await waitFor(() => expect(screen.getByText(HINT)).toBeTruthy());
    expect(screen.queryByDisplayValue("Trip 1 note")).toBeNull();
  });

  it("stays quiet before the first return", async () => {
    detailExtra = { items: [ITEM], supplier_returns: [] };
    await openCase();
    await waitFor(() => expect(screen.getByDisplayValue("Trip 1 note")).toBeTruthy());
    expect(screen.queryByText(HINT)).toBeNull();
  });
});

describe("MobileServiceCase assignee list", () => {
  it("offers Operations colleagues by name without the member records", async () => {
    mount(false, { id: 41, backLabel: "Back" });
    fireEvent.click(await screen.findByText("Info"));
    const assign = await screen.findByText("Assign");
    await waitFor(() => expect(apiGet.mock.calls.map((c) => c[0])).toContain("/api/assr/people"));
    await act(async () => {
      fireEvent.click(assign);
    });
    await waitFor(() =>
      expect(choose).toHaveBeenCalledWith(
        expect.objectContaining({ options: expect.arrayContaining([{ value: "12", label: "Aina" }]) }),
      ),
    );
    expect(apiGet.mock.calls.map((c) => c[0])).not.toContain("/api/users");
  });
});
