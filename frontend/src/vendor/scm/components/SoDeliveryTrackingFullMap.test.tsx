import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, test, vi } from "vitest";
import type { SoLiveLorries } from "../lib/so-live-lorries";

const oneLorry: SoLiveLorries = {
  now: "2026-12-16T02:00:00Z",
  dos: [{
    doId: "7", doNumber: "HC-DO-7", state: "live", date: "2026-12-16", timeRange: null,
    departedAt: null, arrivedAt: null, deliveredAt: null,
    lorry: { id: "L", plate: "VQE 9058", driver: "Ahmad", startedAt: "2026-12-16T01:00:00Z" },
    live: {
      headingHere: false,
      position: { lat: 3.1, lng: 101.6, heading: 0, ignition: true, recordedAt: "2026-12-16T01:59:00Z" },
      driven: [], customer: { lat: 3.2, lng: 101.7 }, earlier: [{ point: { lat: 3.15, lng: 101.65 }, unloadMin: 90 }],
    },
  }],
};

const twoLorries: SoLiveLorries = {
  now: oneLorry.now,
  dos: [
    oneLorry.dos[0],
    { ...oneLorry.dos[0], doId: "8", doNumber: "HC-DO-8", lorry: { id: "M", plate: "VRH 1234", driver: "Ben", startedAt: "2026-12-16T01:10:00Z" } },
  ],
};
let data = oneLorry;

const trackAsks: boolean[] = [];
vi.stubEnv("VITE_GOOGLE_MAPS_API_KEY", "test-key");
vi.mock("../lib/so-live-lorries", async (orig) => ({
  ...(await orig<typeof import("../lib/so-live-lorries")>()),
  useSoLiveLorries: (_docNo: string, withTrack: boolean) => { trackAsks.push(withTrack); return { data, isLoading: false, isError: false, error: null }; },
}));
vi.mock("@vis.gl/react-google-maps", () => ({
  APIProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  Map: () => <div data-testid="google-map" />,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const { SoDeliveryTrackingCard } = await import("./SoDeliveryTracking");

function Search() {
  const l = useLocation();
  return <><div data-testid="search">{l.search}</div><div data-testid="path">{l.pathname}</div></>;
}

function renderAt(url: string) {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>
        <Routes><Route path="*" element={<><SoDeliveryTrackingCard docNo="HC-SO-7" /><Search /></>} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Delivery tracking: Show map opens a full-screen map (Penpot v3)", () => {
  test("an SO with two lorries on the road opens one map for both, headed by the SO", () => {
    localStorage.clear();
    data = twoLorries;
    renderAt("/scm/sales-orders/HC-SO-7");
    expect(screen.getAllByRole("button", { name: "Show map" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: /HC-DO-7/ }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: /HC-DO-8/ }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Show map" }));
    const dialog = screen.getByRole("dialog", { name: "Map for HC-SO-7" });
    expect(dialog.textContent).toContain("2 lorries on the road");
    expect(dialog.textContent).toContain("HC-DO-7 · Lorry VQE 9058");
    expect(dialog.textContent).toContain("HC-DO-8 · Lorry VRH 1234");
    expect(screen.getAllByTestId("google-map")).toHaveLength(1);
    data = oneLorry;
  });

  test("two DOs show as short rows; tapping a row opens its driver and steps", () => {
    localStorage.clear();
    data = twoLorries;
    renderAt("/scm/sales-orders/HC-SO-7");
    expect(screen.queryByText(/Driver Ahmad/)).toBeNull();
    const row = screen.getByRole("button", { name: /HC-DO-7/ });
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Driver Ahmad/)).toBeTruthy();
    expect(screen.queryByText(/Driver Ben/)).toBeNull();
    data = oneLorry;
  });

  test("tapping a lorry shows only that one; tapping it again shows all; tapping another moves the focus", () => {
    localStorage.clear();
    data = twoLorries;
    renderAt("/scm/sales-orders/HC-SO-7?map=lorries");
    const a = () => screen.getByRole("button", { name: /HC-DO-7 · Lorry VQE 9058/ });
    const b = () => screen.getByRole("button", { name: /HC-DO-8 · Lorry VRH 1234/ });
    const faded = (el: HTMLElement) => (el.parentElement as HTMLElement).style.opacity === "0.45";
    expect([a(), b()].map(faded)).toEqual([false, false]);
    fireEvent.click(a());
    expect(a().getAttribute("aria-pressed")).toBe("true");
    expect([faded(a()), faded(b())]).toEqual([false, true]);
    fireEvent.click(a());
    expect([faded(a()), faded(b())]).toEqual([false, false]);
    fireEvent.click(a());
    fireEvent.click(b());
    expect([faded(a()), faded(b())]).toEqual([true, false]);
    data = oneLorry;
  });

  test("no map until Show map is tapped; close returns to the card", () => {
    localStorage.clear();
    renderAt("/scm/sales-orders");
    expect(screen.queryByTestId("google-map")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show map" }));
    expect(screen.getByRole("dialog", { name: "Map for HC-SO-7" })).toBeTruthy();
    expect(screen.getByTestId("google-map")).toBeTruthy();
    expect(screen.getByTestId("search").textContent).toBe("?map=lorries");

    fireEvent.click(screen.getByRole("button", { name: "Close map" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("google-map")).toBeNull();
    expect(screen.getByTestId("search").textContent).toBe("");
  });

  test("a link with ?map= opens straight to the full-screen map, and close stays on the SO", () => {
    localStorage.clear();
    renderAt("/scm/sales-orders/HC-SO-7?map=lorries");
    expect(screen.getByRole("dialog", { name: "Map for HC-SO-7" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close map" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Show map" })).toBeTruthy();
  });

  test("the driven road (Google Routes on the server) is asked for only once the map is open", () => {
    localStorage.clear();
    trackAsks.length = 0;
    renderAt("/scm/sales-orders");
    expect(trackAsks.length).toBeGreaterThan(0);
    expect(trackAsks.every((t) => !t)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show map" }));
    expect(trackAsks).toContain(true);
  });

  test("opened from the SO list, the link names the SO, so a reload reopens this SO and its map; close goes back to the list link", () => {
    localStorage.clear();
    renderAt("/scm/sales-orders");
    fireEvent.click(screen.getByRole("button", { name: "Show map" }));
    expect(screen.getByTestId("path").textContent).toBe("/scm/sales-orders/HC-SO-7");
    expect(screen.getByTestId("search").textContent).toBe("?map=lorries");
    fireEvent.click(screen.getByRole("button", { name: "Close map" }));
    expect(screen.getByTestId("path").textContent).toBe("/scm/sales-orders");
    expect(screen.getByTestId("search").textContent).toBe("");
  });
});
