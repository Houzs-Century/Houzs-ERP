import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../hooks/useToast";
import { DialogProvider } from "../hooks/useDialog";
import { AuthGate } from "./AuthGate";

const { auth, user } = vi.hoisted(() => ({
  auth: { signedIn: true },
  user: { id: 7, name: "ZZTEST Driver", role_name: "Driver", position_name: "Driver", position_policy: { is_fleet: 1 }, permissions: [], permissions_set: new Set(), capabilities: [] },
}));

vi.mock("../api/client", async (orig) => ({
  ...(await orig<typeof import("../api/client")>()),
  api: { get: vi.fn(() => new Promise(() => {})), post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn(), putBinary: vi.fn(), fetchBlobUrl: vi.fn() },
}));
vi.mock("../mobile/useIsMobile", () => ({ useIsMobile: () => false, useShellIsMobile: () => false, isMobileViewportNow: () => false }));
vi.mock("./AuthContext", () => ({
  useAuth: () => ({ user: auth.signedIn ? user : null, loading: false, hasUsers: true, can: () => false, pageAccess: () => "none", logout: vi.fn(), reload: vi.fn() }),
}));

function mount() {
  window.history.replaceState(null, "", "/profile");
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/profile"]}>
        <ToastProvider>
          <DialogProvider>
            <AuthGate><div>computer pages</div></AuthGate>
          </DialogProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => vi.stubGlobal("Capacitor", { isNativePlatform: () => true }));
afterEach(() => {
  auth.signedIn = true;
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("a driver on a wide screen", () => {
  it("keeps the phone layout inside the phone app, with only the tabs that open", async () => {
    mount();
    expect(await screen.findByRole("button", { name: "Profile" }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Menu" })).toBeTruthy();
    for (const name of ["Orders", "Service", "Calendar"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByText("computer pages")).toBeNull();
  });

  it("finds the privacy policy on the phone profile, and no notification row that cannot work", async () => {
    mount();
    const link = await screen.findByRole("link", { name: "Privacy policy" }, { timeout: 8000 });
    expect(link.getAttribute("href")).toMatch(/privacy\/houzs-erp\.html$/);
    expect(screen.queryByText("Notification settings")).toBeNull();
  });

  it("finds the privacy policy on the computer sign-in page", async () => {
    vi.stubGlobal("Capacitor", undefined);
    auth.signedIn = false;
    mount();
    const link = await screen.findByRole("link", { name: "Privacy policy" }, { timeout: 8000 });
    expect(link.getAttribute("href")).toMatch(/privacy\/houzs-erp\.html$/);
  });

  it("gets the computer pages in a browser, as before", () => {
    vi.stubGlobal("Capacitor", undefined);
    mount();
    expect(screen.getByText("computer pages")).toBeTruthy();
  });
});
