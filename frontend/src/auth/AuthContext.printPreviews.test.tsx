import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { post, get } = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock("../api/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("../api/client")>();
  return { ...real, api: { ...real.api, post, get } };
});
vi.mock("../lib/nativePush", () => ({ registerNativePush: vi.fn(), unregisterNativePush: vi.fn() }));
vi.mock("../lib/tableLayouts", () => ({ hydrateTableLayouts: vi.fn() }));

import { AuthProvider, useAuth } from "./AuthContext";

let auth: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("signing out", () => {
  it("deletes the printed previews before the page reloads", async () => {
    const order: string[] = [];
    vi.stubGlobal("caches", { delete: vi.fn(async (name: string) => { order.push(`delete ${name}`); return true; }) });
    vi.stubGlobal("location", { ...window.location, reload: () => order.push("reload") });
    post.mockResolvedValue({});
    get.mockResolvedValue({ user: { id: 1, permissions: [] }, has_users: true });
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(auth).toBeDefined());

    await auth.logout();

    expect(order).toEqual(["delete houzs-print-preview", "reload"]);
  });
});
