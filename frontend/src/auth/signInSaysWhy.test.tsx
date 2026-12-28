import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/nativePush", () => ({ registerNativePush: vi.fn(), unregisterNativePush: vi.fn() }));
vi.mock("../lib/tableLayouts", () => ({ hydrateTableLayouts: vi.fn() }));
vi.mock("../components/AmbientSnow", () => ({ AmbientSnow: () => null }));
vi.mock("../components/CompanyMark", () => ({ CompanyMark: () => null }));
vi.mock("../hooks/useBranding", () => ({ useBranding: () => ({ companyCode: "HOUZS", companyName: "Houzs Century" }) }));

import { MobileLogin } from "../mobile/MobileLogin";
import { AuthProvider, useAuth } from "./AuthContext";
import { ForgotPasswordScreen, LoginScreen } from "./AuthScreens";

type Answer = "offline" | { status: number; body: unknown };
let answers: Record<string, Answer>;
let calls: string[];

const ok = (body: unknown): Answer => ({ status: 200, body });
const fails = (status: number, error = "x"): Answer => ({ status, body: { error } });
const me = ok({ user: { id: 1, permissions: [] } });
const sent = (path: string) => calls.filter((c) => c === path).length;

function Screen({ phone }: { phone: boolean }) {
  const { user, loading } = useAuth();
  if (loading) return <div>Loading</div>;
  if (user) return <div>ERP opened</div>;
  return phone ? <MobileLogin /> : <LoginScreen />;
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(120_000));
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const said = () => screen.queryByRole("alert")?.textContent ?? null;

async function open(phone: boolean) {
  render(<AuthProvider><Screen phone={phone} /></AuthProvider>);
  await settle();
}

function type(placeholder: string, value: string) {
  fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
}

function typeAccount() {
  type("you@houzscentury.com", "a@example.test");
  type("••••••••", "a-long-password");
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  calls = [];
  answers = { "/api/auth/status": ok({ has_users: true }), "/api/auth/me": me, "/api/auth/login": ok({ token: "t1" }) };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const path = new URL(url, "http://localhost").pathname;
    calls.push(path);
    const answer = answers[path] ?? fails(404);
    if (answer === "offline") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe.each([["phone", true], ["computer", false]])("sign-in on the %s says why it did not work", (_name, phone) => {
  it("no internet: says so, not that something may have been saved twice", async () => {
    answers["/api/auth/login"] = "offline";
    await open(phone);
    typeAccount();
    await press(/^sign in$/i);
    expect(said()).toBe("Can't reach the ERP. Check your internet, then sign in again.");
  });

  it("wrong password keeps its one vague sentence", async () => {
    answers["/api/auth/login"] = fails(401, "Invalid credentials");
    await open(phone);
    typeAccount();
    await press(/^sign in$/i);
    expect(said()).toBe("Email or password is incorrect.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it.each([["the server fails", fails(500)], ["the internet drops", "offline" as const]])(
    "password accepted, then %s: Try again opens the ERP without a second sign-in",
    async (_why, answer) => {
      answers["/api/auth/me"] = answer;
      await open(phone);
      typeAccount();
      await press(/^sign in$/i);
      expect(said()).toBe("Your password is correct, but the ERP did not open. Please try again.");
      await press("Try again");
      expect(said()).toBe("Your password is correct, but the ERP did not open. Please try again.");

      answers["/api/auth/me"] = me;
      await press("Try again");
      expect(screen.getByText("ERP opened")).toBeTruthy();
      expect(sent("/api/auth/login")).toBe(1);
    },
  );

  it("changing the password after that signs in afresh", async () => {
    answers["/api/auth/me"] = fails(500);
    await open(phone);
    typeAccount();
    await press(/^sign in$/i);
    type("••••••••", "another-password");
    expect(said()).toBeNull();
    answers["/api/auth/me"] = me;
    await press(/^sign in$/i);
    expect(sent("/api/auth/login")).toBe(2);
  });

  it("a two-step code is sent once, and Try again does not send it again", async () => {
    answers["/api/auth/login"] = ok({ totp_required: true, challenge: "c1" });
    answers["/api/auth/totp/login"] = ok({ token: "t2" });
    answers["/api/auth/me"] = fails(500);
    await open(phone);
    typeAccount();
    await press(/^sign in$/i);
    type("123456", "482913");
    await press("Verify");
    expect(said()).toBe("Your code is correct, but the ERP did not open. Please try again.");
    answers["/api/auth/me"] = me;
    await press("Try again");
    expect(screen.getByText("ERP opened")).toBeTruthy();
    expect(sent("/api/auth/totp/login")).toBe(1);
  });

  it("a driver's PIN sign-in says the same things", async () => {
    answers["/api/auth/pin-login"] = "offline";
    await open(phone);
    await press(/driver or helper/i);
    const fill = () => {
      fireEvent.change(screen.getByLabelText("Staff code"), { target: { value: "0042" } });
      fireEvent.change(screen.getByLabelText("PIN"), { target: { value: "482913" } });
    };
    fill();
    await press("Sign in");
    expect(said()).toBe("Can't reach the ERP. Check your internet, then sign in again.");

    answers["/api/auth/pin-login"] = ok({ token: "t3" });
    answers["/api/auth/me"] = fails(500);
    fill();
    await press("Sign in");
    expect(said()).toBe("Your PIN is correct, but the ERP did not open. Please try again.");
    answers["/api/auth/me"] = me;
    await press("Try again");
    expect(screen.getByText("ERP opened")).toBeTruthy();
    expect(sent("/api/auth/pin-login")).toBe(2);
  });

  it.each([["the server fails", fails(500)], ["there is no internet", "offline" as const]])(
    "opening while signed in when %s: keeps the sign-in and offers Try again",
    async (_why, answer) => {
      localStorage.setItem("auth:token", "kept");
      answers["/api/auth/me"] = answer;
      await open(phone);
      expect(screen.getByText("Can't reach the ERP")).toBeTruthy();
      expect(screen.queryByPlaceholderText("••••••••")).toBeNull();
      await press("Try again");
      expect(screen.getByText("Can't reach the ERP")).toBeTruthy();
      expect(localStorage.getItem("auth:token")).toBe("kept");

      answers["/api/auth/me"] = me;
      await press("Try again");
      expect(screen.getByText("ERP opened")).toBeTruthy();
      expect(sent("/api/auth/login")).toBe(0);
    },
  );

  it("another account can sign in from there", async () => {
    localStorage.setItem("auth:token", "kept");
    answers["/api/auth/me"] = "offline";
    await open(phone);
    await press("Sign in with another account");
    expect(screen.getByPlaceholderText("••••••••")).toBeTruthy();
  });

  it.each([["ended", 401], ["not allowed", 403]])("a sign-in that is %s goes to the normal sign-in", async (_why, status) => {
    localStorage.setItem("auth:token", "old");
    answers["/api/auth/me"] = fails(status);
    await open(phone);
    expect(screen.queryByText("Can't reach the ERP")).toBeNull();
    expect(screen.getByPlaceholderText("••••••••")).toBeTruthy();
  });
});

describe("asking for a reset link", () => {
  const ask = async () => {
    render(<ForgotPasswordScreen />);
    type("you@houzscentury.com", "a@example.test");
    await press("Send reset link");
  };

  it.each([
    ["no internet", "offline" as const, "The link was not sent. Check your internet, then try again."],
    ["a server failure", fails(500), "The link was not sent. Please try again in a few minutes."],
  ])("%s: says it was not sent and keeps the email", async (_why, answer, text) => {
    answers["/api/auth/forgot-password"] = answer;
    await ask();
    expect(said()).toBe(text);
    expect(screen.queryByText("Check your email")).toBeNull();
    expect((screen.getByPlaceholderText("you@houzscentury.com") as HTMLInputElement).value).toBe("a@example.test");

    answers["/api/auth/forgot-password"] = ok({ ok: true });
    await press("Send reset link");
    expect(screen.getByText("Check your email")).toBeTruthy();
  });
});
