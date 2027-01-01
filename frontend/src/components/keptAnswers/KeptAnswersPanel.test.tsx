import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../hooks/useToast";
import { RefusedClockIns } from "../../pages/hr/RefusedClockIns";
import { KeptAnswersPanel } from "./KeptAnswersPanel";

const { get, post, fetchBlobUrl } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), fetchBlobUrl: vi.fn() }));
vi.mock("../../api/client", () => ({ api: { get, post, fetchBlobUrl }, onForbidden: () => () => {} }));

const show = (page: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider>{page}</ToastProvider></QueryClientProvider>);

beforeEach(() => {
  get.mockReset();
  post.mockReset().mockResolvedValue({ ok: true });
});

const answer = (more: Record<string, unknown> = {}) => ({
  id: "a b", at: "2030-01-15T02:00:00.000Z", why: "The order was not updated.", event: "amend", orders: ["SO-TEST-9"], details: [{ label: "New date", value: "20/01/2030" }], newer: false, retry: true, ...more,
});

describe("customer answers that need a person", () => {
  it("takes no room when there are none", async () => {
    get.mockResolvedValue({ rows: [] });
    const { container } = show(<KeptAnswersPanel kind="orders" />);
    await waitFor(() => expect(get).toHaveBeenCalledWith("/api/scm/kept-answers"));
    expect(container.querySelector("section")).toBeNull();
  });

  it("says how many, then what each customer answered and why, and tries it again", async () => {
    get.mockResolvedValue({ rows: [answer(), answer({ id: "c" })] });
    show(<KeptAnswersPanel kind="orders" />);
    expect(await screen.findByText("2 customer answers need you")).toBeTruthy();
    expect(screen.queryByText("SO-TEST-9")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getAllByText("SO-TEST-9")).toHaveLength(2);
    expect(screen.getAllByText("Customer asked for another date, 2030/01/15 10:00")).toHaveLength(2);
    expect(screen.getAllByText("20/01/2030")).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[0]);
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/scm/kept-answers/a%20b/again", {}));
  });

  it("once the customer answered again, the older one can only be taken off the list", async () => {
    get.mockResolvedValue({ rows: [answer({ newer: true })] });
    show(<KeptAnswersPanel kind="orders" />);
    fireEvent.click(await screen.findByRole("button", { name: "Show" }));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Take off the list" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/scm/kept-answers/a%20b/settled", {}));
  });

  it("a row of the Delivery sheet is typed by a person, never put in again", async () => {
    get.mockResolvedValue({ rows: [answer({ event: "sheet", retry: false })] });
    show(<KeptAnswersPanel kind="orders" />);
    fireEvent.click(await screen.findByRole("button", { name: "Show" }));
    expect(screen.getByText("Changed in the Delivery sheet, 2030/01/15 10:00")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("button", { name: "I changed the order myself" })).toBeTruthy();
  });

  it("on Service Cases: says what came, and opens the photo that came with it", async () => {
    get.mockResolvedValue({ rows: [answer({ event: null, orders: [], what: "Photo or file from the Google Form", file: true })] });
    const tab = { location: { href: "" }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    fetchBlobUrl.mockResolvedValue("blob:made-up");
    show(<KeptAnswersPanel kind="cases" />);
    expect(await screen.findByText("1 service case message needs you")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByText("No service case yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open the file" }));
    await waitFor(() => expect(tab.location.href).toBe("blob:made-up"));
    fireEvent.click(screen.getByRole("button", { name: "I entered it myself" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/system-upgrade/service-calls/a%20b/settled", {}));
  });

  it("says so when the list cannot be read", async () => {
    get.mockRejectedValue(new Error("No answer"));
    show(<KeptAnswersPanel kind="orders" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not check the customer answers");
  });
});

describe("clock-ins pressed during maintenance", () => {
  it("lists who pressed, and clears exactly the lines on show", async () => {
    get.mockResolvedValue({ rows: [{ id: "one", at: "2030-01-15T02:00:00.000Z", employee: { id: 1, empNo: "T-001", name: "Test Person" } }, { id: "two", at: "2030-01-15T02:05:00.000Z", employee: null }] });
    show(<RefusedClockIns />);
    expect(await screen.findByText("T-001 Test Person")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /clear the list/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/system-upgrade/clock-ins/done", { ids: ["one", "two"] }));
  });
});
