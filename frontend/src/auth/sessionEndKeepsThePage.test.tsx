import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { shell, reloaded } = vi.hoisted(() => ({ shell: { phone: false }, reloaded: vi.fn() }));
vi.mock("../lib/nativePush", () => ({ registerNativePush: vi.fn(), unregisterNativePush: vi.fn() }));
vi.mock("../lib/tableLayouts", () => ({ hydrateTableLayouts: vi.fn() }));
vi.mock("../components/AmbientSnow", () => ({ AmbientSnow: () => null }));
vi.mock("../components/CompanyMark", () => ({ CompanyMark: () => null }));
vi.mock("../hooks/useBranding", () => ({ useBranding: () => ({ companyCode: "HOUZS", companyName: "Houzs Century" }) }));
vi.mock("../hooks/useNotifications", () => ({ NotificationsProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("../mobile/useIsMobile", () => ({ useIsMobile: () => shell.phone, useShellIsMobile: () => shell.phone, isMobileViewportNow: () => shell.phone }));
vi.mock("../mobile/MobileApp", async () => ({ MobileApp: (await import("./sessionEndPage.fixture")).Page }));

import { api } from "../api/client";
import { DialogProvider } from "../hooks/useDialog";
import { ToastProvider } from "../hooks/useToast";
import { AUTH_TOKEN_KEY, clearAuthToken, writeAuthToken } from "../lib/authToken";
import { queryClient } from "../lib/queryClient";
import { resetLeaveGuardForTests } from "../lib/leaveGuard";
import { releaseRequests } from "../lib/sessionHold";
import { authedFetch } from "../vendor/scm/lib/authed-fetch";
import { AuthProvider } from "./AuthContext";
import { AuthGate } from "./AuthGate";
import { Page, saves } from "./sessionEndPage.fixture";

const EXPIRED = "Your session has expired. Please sign in again.";
const aina = { id: 1, name: "ZZTEST Aina", email: "aina@example.test", permissions: [] };
const badrul = { id: 2, name: "ZZTEST Badrul", email: "badrul@example.test", permissions: [] };

interface Answer { status: number; body: unknown }
const ok = (body: unknown): Answer => ({ status: 200, body });
const no = (status: number, error: string): Answer => ({ status, body: { error } });
let sessions: Map<string, object>;
let signsInAs: object;
let calls: string[];
let special: Record<string, Answer>;

function answer(path: string, token: string): Answer {
  if (path === "/api/auth/status") return ok({ has_users: true });
  if (path === "/api/auth/login" || path === "/api/auth/pin-login") {
    const next = `token-${sessions.size + 1}`;
    sessions.set(next, signsInAs);
    return ok({ token: next });
  }
  const user = sessions.get(token);
  if (!user) return no(401, EXPIRED);
  if (path === "/api/auth/me") return ok({ user });
  return special[path] ?? ok({ rows: ["ZZTEST row"] });
}

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name, hidden: true }));
  await settle(50);
};
const cover = () => document.querySelector("[data-session-cover]");
const note = () => screen.getByLabelText<HTMLInputElement>("Note", { selector: "input" });
const typeNote = (value: string) => {
  fireEvent.focusIn(note());
  fireEvent.change(note(), { target: { value } });
};
const signIn = async () => {
  fireEvent.change(screen.getByPlaceholderText("••••••••"), { target: { value: "a-long-password" } });
  await press(/^sign in$/i);
};
let reads = 0;
const endSession = async () => {
  sessions.clear();
  await act(async () => {
    void api.get(`/api/zztest-${++reads}`).catch(() => {});
    await vi.advanceTimersByTimeAsync(50);
  });
};
const storageSays = async (token: string | null) => {
  if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
  else localStorage.removeItem(AUTH_TOKEN_KEY);
  await act(async () => {
    window.dispatchEvent(new StorageEvent("storage", { key: AUTH_TOKEN_KEY }));
    await vi.advanceTimersByTimeAsync(50);
  });
};

async function open(phone: boolean, user: object = aina) {
  shell.phone = phone;
  sessions.set("token-1", user);
  writeAuthToken("token-1");
  render(
    <MemoryRouter>
      <ToastProvider>
        <DialogProvider>
          <AuthProvider>
            <AuthGate><Page /></AuthGate>
          </AuthProvider>
        </DialogProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
  await settle(50);
  await settle(11_000);
  await vi.dynamicImportSettled();
  await settle(50);
}

beforeEach(async () => {
  await Promise.all([import("./SessionCover"), import("../mobile/MobileLogin"), import("../mobile/workInProgress")]);
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  sessions = new Map();
  signsInAs = aina;
  calls = [];
  special = {};
  saves.length = 0;
  reloaded.mockReset();
  const real = window.location;
  vi.stubGlobal("location", {
    get pathname() { return real.pathname; },
    get search() { return real.search; },
    get hash() { return real.hash; },
    get href() { return real.href; },
    get hostname() { return real.hostname; },
    get origin() { return real.origin; },
    reload: reloaded,
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname;
    calls.push(path);
    const sent = (new Headers(init?.headers).get("Authorization") ?? "").replace("Bearer ", "");
    const { status, body } = answer(path, sent);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearAuthToken();
  releaseRequests();
  resetLeaveGuardForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe.each([["computer", false], ["phone", true]])("the session ends on the %s", (_name, phone) => {
  const TYPED = phone ? "What you typed is still here. Sign in to go back to it." : "Your session ended. What you typed is still here.";

  it("while someone is typing: the page stays under the sign-in and comes back as it was", async () => {
    await open(phone);
    typeNote("ZZTEST half done");
    const field = note();
    const refetch = vi.spyOn(queryClient, "invalidateQueries");
    await endSession();

    expect(cover()?.textContent).toContain(TYPED);
    expect(cover()?.textContent).toContain(phone ? "Your session ended" : "Sign in to carry on");
    const email = screen.getByPlaceholderText<HTMLInputElement>("you@houzscentury.com");
    expect([email.value, email.readOnly]).toEqual(["aina@example.test", true]);
    expect(screen.queryByText(/driver or helper/i)).toBeNull();
    expect(cover()?.querySelector("style")?.textContent).toContain("visibility: hidden !important");

    await signIn();
    expect(cover()).toBeNull();
    expect(note()).toBe(field);
    expect(field.value).toBe("ZZTEST half done");
    expect(refetch).not.toHaveBeenCalledWith();
    expect(screen.getByRole("status").textContent).toContain("Signed in again. This page is not saved yet.");
    expect(reloaded).not.toHaveBeenCalled();
  });

  it("drops the saved print previews while the page stays covered", async () => {
    const dropped = vi.fn(async (_name: string) => true);
    vi.stubGlobal("caches", { delete: dropped });
    await open(false);
    dropped.mockClear();
    await endSession();
    expect(cover()).not.toBeNull();
    expect(dropped).toHaveBeenCalledWith("houzs-print-preview");
  });

  it("with nothing typed: says why, and anyone may sign in", async () => {
    await open(phone);
    await endSession();
    expect(cover()?.textContent).toContain(phone ? "Please sign in again." : "Your session ended. Please sign in again.");
    expect(cover()?.textContent).not.toContain("What you typed");
    expect(screen.getByPlaceholderText<HTMLInputElement>("you@houzscentury.com").readOnly).toBe(false);
    expect(screen.getByText(/driver or helper/i)).toBeTruthy();

    const refetch = vi.spyOn(queryClient, "invalidateQueries");
    await signIn();
    expect(cover()).toBeNull();
    expect(refetch).toHaveBeenCalledWith();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("on Save: opens the sign-in, sends nothing by itself, and Save works afterwards", async () => {
    await open(phone);
    typeNote("ZZTEST half done");
    sessions.clear();
    await press("Save");
    expect(cover()?.textContent).toContain(TYPED);
    expect(saves).toEqual([]);

    await signIn();
    expect(note().value).toBe("ZZTEST half done");
    expect(saves).toEqual(["Your session had ended, so nothing was saved. Please try again."]);
    await press("Save");
    expect(saves[1]).toBe("saved");
    expect(calls.filter((c) => c === "/api/scm/zztest-orders")).toHaveLength(2);
  });

  it("a save that first reads something does not send itself after the sign-in", async () => {
    await open(phone);
    typeNote("ZZTEST half done");
    sessions.clear();
    await press("Check and save");
    expect(cover()?.textContent).toContain(TYPED);
    await signIn();
    await settle(5_000);
    expect(calls).toContain("/api/scm/zztest-check");
    expect(calls).not.toContain("/api/scm/zztest-orders");
    expect(saves).toEqual(["Your session had ended, so nothing was saved. Please try again."]);
    await press("Check and save");
    expect(saves[1]).toBe("saved");
  });

  it("another account: asks first, Go back keeps the page, Discard drops it", async () => {
    await open(phone);
    typeNote("ZZTEST half done");
    await endSession();
    await press("Not you? Sign in with another account");
    const asks = "What ZZTEST Aina typed on this page has not been saved. If you go on, it is lost.";
    expect(cover()?.textContent).toContain(asks);

    await press("Go back");
    expect(cover()?.textContent).not.toContain(asks);
    expect(note().value).toBe("ZZTEST half done");
    expect(reloaded).not.toHaveBeenCalled();

    await press("Not you? Sign in with another account");
    await press("Discard and go on");
    expect(screen.queryByLabelText("Note")).toBeNull();
    expect(reloaded).toHaveBeenCalled();
  });

  it("another person signing in with nothing typed never sees the first person's page", async () => {
    await open(phone);
    await endSession();
    signsInAs = badrul;
    await signIn();
    expect(screen.queryByLabelText("Note")).toBeNull();
    expect(reloaded).toHaveBeenCalled();
  });

  it("forgot password opens over the page and comes back without losing it", async () => {
    await open(phone);
    typeNote("ZZTEST half done");
    await endSession();
    fireEvent.click(screen.getByText("Forgot password?"));
    await settle(50);
    expect(window.location.hash).toBe("");
    fireEvent.click(screen.getByText(/back to sign in/i));
    await settle(50);
    await signIn();
    expect(note().value).toBe("ZZTEST half done");
  });
});

describe("what does and does not end the session", () => {
  it("a wrong PIN or any other refusal leaves the page alone", async () => {
    await open(false);
    special["/api/scm/zztest-orders"] = { status: 401, body: { error: "bad_pin" } };
    typeNote("ZZTEST half done");
    await press("Save");
    expect(cover()).toBeNull();
    expect(saves).toHaveLength(1);
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBe("token-1");
  });

  it("a driver with something typed gets the staff code form, and another driver does not get the page", async () => {
    await open(true, { ...aina, session_origin: "field" });
    typeNote("ZZTEST half done");
    await endSession();
    signsInAs = badrul;
    fireEvent.change(screen.getByLabelText("Staff code"), { target: { value: "0042" } });
    const signInByPin = async () => {
      fireEvent.change(screen.getByLabelText("PIN", { selector: "input" }), { target: { value: "482913" } });
      await press(/^sign in$/i);
    };
    expect(screen.queryByText("Sign in with email instead")).toBeNull();
    expect(screen.getByText("Not you? Sign in with another account")).toBeTruthy();
    await signInByPin();
    expect(cover()?.textContent).toContain("This page still holds what ZZTEST Aina typed.");
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
    signsInAs = { ...aina, session_origin: "field" };
    await signInByPin();
    expect(cover()).toBeNull();
    expect(note().value).toBe("ZZTEST half done");
  });
});

describe("while the sign-in covers the page", () => {
  it("reads wait and go out once each, writes are refused", async () => {
    await open(false);
    await endSession();
    calls = [];
    const got: unknown[] = [];
    const ask = () => authedFetch("/zztest-list").then((r) => got.push(r));
    void ask(); void ask(); void ask();
    await expect(api.post("/api/zztest", {})).rejects.toThrow("nothing was saved");
    await settle(60_000);
    expect(calls).toEqual([]);
    await signIn();
    expect(got).toHaveLength(3);
    expect(calls.filter((c) => c === "/api/scm/zztest-list")).toHaveLength(1);
  });

  it("keys do not reach the page underneath", async () => {
    await open(false);
    await endSession();
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    fireEvent.keyDown(document.body, { key: "Enter" });
    fireEvent.keyDown(screen.getByPlaceholderText("••••••••"), { key: "Enter" });
    fireEvent.keyDown(screen.getByPlaceholderText("••••••••"), { key: "Escape" });
    window.removeEventListener("keydown", heard);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("another tab of the same browser", () => {
  it("its session ending covers this one too, and its sign-in brings this one back", async () => {
    await open(false);
    typeNote("ZZTEST half done");
    await storageSays(null);
    expect(cover()?.textContent).toContain("What you typed is still here");
    sessions.set("token-9", aina);
    await storageSays("token-9");
    expect(cover()).toBeNull();
    expect(note().value).toBe("ZZTEST half done");
    expect(reloaded).not.toHaveBeenCalled();
  });

  it("logging out there still closes this one", async () => {
    await open(false);
    localStorage.setItem("auth:signed-out", "1");
    await storageSays(null);
    expect(cover()).toBeNull();
    expect(reloaded).toHaveBeenCalled();
  });

  it("another person there reloads an untouched page, and covers one with typed text", async () => {
    await open(false);
    sessions.set("token-9", badrul);
    typeNote("ZZTEST half done");
    await storageSays("token-9");
    expect(cover()?.textContent).toContain("What you typed is still here");
    expect(reloaded).not.toHaveBeenCalled();
    cleanup();
    releaseRequests();
    await open(false);
    await storageSays("token-9");
    expect(reloaded).toHaveBeenCalled();
  });
});
