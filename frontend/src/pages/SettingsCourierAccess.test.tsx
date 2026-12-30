import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "../types";

const { state, queries } = vi.hoisted(() => ({ state: { user: {} as unknown, level: "none" }, queries: vi.fn() }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: state.user, can: () => false, pageAccess: () => state.level }) }));
vi.mock("../hooks/useQuery", () => ({
  useQuery: (key: string, _fetch: unknown, _deps: unknown, options?: { enabled?: boolean }) => {
    if (options?.enabled !== false) queries(key);
    return { data: null, loading: true, error: null, reload: vi.fn() };
  },
}));
vi.mock("../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("./settings/CourierTab", () => ({ CourierTab: () => <p>Courier settings here</p> }));

import { PageGuard } from "../auth/PageGuard";
import { makeNavVisible } from "../components/navFilter";
import { NAV_TABS } from "../components/Sidebar";
import { Settings } from "./Settings";

const person = (over: Partial<AuthUser> & { caps?: Record<string, boolean> }) =>
  ({ permissions: [], position_capabilities: [], capabilities: over.caps ?? {}, ...over }) as unknown as AuthUser;
const configWriter = person({ caps: { "scm.courierSettings.open": true } });

const open = (address: string) =>
  render(<MemoryRouter initialEntries={[address]}><PageGuard page="settings" minLevel="full" allowCapability="scm.courierSettings.open"><Settings /></PageGuard></MemoryRouter>);

beforeEach(() => {
  state.level = "none";
  queries.mockReset();
});

describe("Settings for people who only have the courier settings", () => {
  it("shows them the Courier tab alone, whatever tab the link names, and loads nothing else", () => {
    state.user = configWriter;
    open("/settings?tab=branding");
    expect(screen.getByText("Courier settings here")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Branding" })).toBeNull();
    expect(queries).not.toHaveBeenCalled();
  });

  it("stays shut for everybody else", () => {
    state.user = person({});
    open("/settings?tab=courier");
    expect(screen.queryByText("Courier settings here")).toBeNull();
  });

  it("keeps every tab for a settings admin", () => {
    state.user = person({ permissions: ["*"], caps: { "scm.postage.on": true } });
    state.level = "full";
    open("/settings?tab=courier");
    expect(screen.getByText("Courier settings here")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Branding" })).toBeTruthy();
  });

  it("hides the Courier tab from a settings admin who may not change the switch while postage by SPX is off", () => {
    state.user = person({});
    state.level = "full";
    open("/settings?tab=courier");
    expect(screen.queryByText("Courier settings here")).toBeNull();
    expect(screen.queryByRole("button", { name: "Courier" })).toBeNull();
    expect(screen.getByRole("button", { name: "Branding" })).toBeTruthy();
  });

  it("shows the Settings entry in the sidebar to the same people", () => {
    const entry = NAV_TABS.find((t) => t.to === "/settings")!;
    const visible = (user: AuthUser) => makeNavVisible({ user, can: () => false, pageAccess: () => "none" })(entry);
    expect(visible(configWriter)).toBe(true);
    expect(visible(person({}))).toBe(false);
  });
});
