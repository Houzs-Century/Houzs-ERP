import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  post.mockReset().mockResolvedValue({ token: "test-token" });
  get.mockReset().mockResolvedValue({ user: { id: 1, permissions: [] }, has_users: true });
  render(<AuthProvider><Probe /></AuthProvider>);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("what a sign-in asks the server to remember", () => {
  it.each([
    ["the phone app", true],
    ["a browser", false],
  ])("says it is in %s", async (_name, app) => {
    if (app) vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
    await waitFor(() => expect(auth).toBeDefined());
    await auth.login("a@example.test", "a-long-password", true);
    expect(post).toHaveBeenCalledWith("/api/auth/login", expect.objectContaining({ remember: true, app }));
  });

  it.each([
    [true, localStorage, sessionStorage],
    [false, sessionStorage, localStorage],
  ])("a crew sign-in with remember=%s keeps the token in that store only", async (remember, kept, empty) => {
    await auth.pinLogin("EMP-0042", "482913", remember);
    expect(post).toHaveBeenCalledWith("/api/auth/pin-login", { login: "EMP-0042", pin: "482913", remember });
    expect(kept.getItem("auth:token")).toBe("test-token");
    expect(empty.getItem("auth:token")).toBeNull();
  });
});
