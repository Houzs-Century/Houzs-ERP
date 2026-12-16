import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, test, vi } from "vitest";
import type { SoLiveLorries } from "../lib/so-live-lorries";

const data: SoLiveLorries = {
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

vi.stubEnv("VITE_GOOGLE_MAPS_API_KEY", "test-key");
vi.mock("../lib/so-live-lorries", async (orig) => ({
  ...(await orig<typeof import("../lib/so-live-lorries")>()),
  useSoLiveLorries: () => ({ data, isLoading: false, isError: false, error: null }),
}));
vi.mock("@vis.gl/react-google-maps", () => ({
  APIProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  Map: () => <div data-testid="google-map" />,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const { SoDeliveryTrackingCard } = await import("./SoDeliveryTracking");

function Search() {
  return <div data-testid="search">{useLocation().search}</div>;
}

function renderAt(url: string) {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>
        <Routes><Route path="/so" element={<><SoDeliveryTrackingCard docNo="HC-SO-7" /><Search /></>} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Delivery tracking: Show map opens a full-screen map (Penpot v3)", () => {
  test("no map until Show map is tapped; close returns to the card", () => {
    localStorage.clear();
    renderAt("/so");
    expect(screen.queryByTestId("google-map")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show map" }));
    expect(screen.getByRole("dialog", { name: "Map for HC-DO-7" })).toBeTruthy();
    expect(screen.getByTestId("google-map")).toBeTruthy();
    expect(screen.getByTestId("search").textContent).toBe("?map=7");

    fireEvent.click(screen.getByRole("button", { name: "Close map" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("google-map")).toBeNull();
    expect(screen.getByTestId("search").textContent).toBe("");
  });

  test("a link with ?map= opens straight to the full-screen map, and close stays on the SO", () => {
    localStorage.clear();
    renderAt("/so?map=7");
    expect(screen.getByRole("dialog", { name: "Map for HC-DO-7" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close map" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Show map" })).toBeTruthy();
  });
});
