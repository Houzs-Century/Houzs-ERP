import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PerformancePanel, type PerfRoute } from "./PerformancePanel";

const { state } = vi.hoisted(() => ({ state: { data: null as unknown, error: null as string | null } }));

vi.mock("../../api/client", () => ({ api: { get: vi.fn() } }));
vi.mock("../../hooks/useQuery", () => ({
  useQuery: () => ({ data: state.data, loading: false, fetching: false, placeholder: false, error: state.error, reload: vi.fn() }),
}));

const route = (over: Partial<PerfRoute>): PerfRoute => ({
  method: "GET", route: "/api/x", n: 40, p50: "200", p95: "4200", p99: "-", "over3s%": "12.5", ...over,
});
const window_ = (over: object) => ({ requests: 2000, slowRequests: 30, slowSharePct: 1.5, slowest: [], busiest: [], writesByCompany: [], ...over });
const show = () => render(<MemoryRouter><PerformancePanel /></MemoryRouter>);

beforeEach(() => { state.data = null; state.error = null; });

describe("PerformancePanel", () => {
  it("says in plain words that two secrets turn it on", () => {
    state.data = { configured: false, needs: ["AE_QUERY_TOKEN", "CF_ACCOUNT_ID"] };
    show();
    expect(screen.getByText("Not set up yet. Two secrets turn this on.")).toBeTruthy();
    expect(screen.getByText("AE_QUERY_TOKEN, CF_ACCOUNT_ID")).toBeTruthy();
  });

  it("shows the slow share and both boards, and switches to 7 days", () => {
    state.data = {
      configured: true, ok: true, slowMs: 3000, minCount: 20,
      windows: {
        "24h": window_({ slowest: [route({ route: "/api/slow" })], busiest: [route({ route: "/api/busy", n: 900, "over3s%": "0.0" })] }),
        "7d": window_({ slowSharePct: 2.25, writesByCompany: [route({ method: "POST", route: "/api/save", company: "2" })] }),
      },
    };
    show();
    expect(screen.getByText("1.5%")).toBeTruthy();
    expect(screen.getByText("GET /api/slow")).toBeTruthy();
    expect(screen.getByText("GET /api/busy")).toBeTruthy();
    expect(screen.getAllByText("4.2 s").length).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
    expect(screen.getByText("2.25%")).toBeTruthy();
    expect(screen.getByText("POST /api/save")).toBeTruthy();
  });

  it("shows why the figures could not be read", () => {
    state.data = { configured: true, ok: false, error: "Cloudflare refused the token." };
    show();
    expect(screen.getByText("Could not read the speed figures: Cloudflare refused the token.")).toBeTruthy();
  });

  it("lists the outside services even when no request was recorded", () => {
    state.data = {
      configured: true, ok: true, slowMs: 3000, minCount: 20,
      windows: { "24h": window_({ requests: 0 }), "7d": window_({}) },
      egress: [{ host: "api.resend.com", n: 1200, failures: 3, avg: "450", max: "2500" }],
    };
    show();
    expect(screen.getByText("api.resend.com")).toBeTruthy();
    expect(screen.getByText("1,200")).toBeTruthy();
    expect(screen.getByText("2.5 s")).toBeTruthy();
  });

  it("says no calls are recorded when the answer carries none", () => {
    state.data = { configured: true, ok: true, slowMs: 3000, minCount: 20, windows: { "24h": window_({}), "7d": window_({}) } };
    show();
    expect(screen.getByText("No calls recorded yet.")).toBeTruthy();
  });
});
