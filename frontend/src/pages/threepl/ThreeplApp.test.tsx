import { Suspense, use } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { ThreeplApp } from "./ThreeplApp";
import { threeplApi, ThreeplApiError } from "./api";

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/3pl/setup#t=link-secret");
  vi.spyOn(threeplApi, "readLink").mockResolvedValue({ name: "Aina", email: "aina@example.com", purpose: "setup" });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("3PL set-password link", () => {
  it("reads the link and then takes the secret out of the address bar", async () => {
    render(<BrowserRouter><ThreeplApp /></BrowserRouter>);

    expect(await screen.findByRole("heading", { name: "Choose your password" })).toBeTruthy();
    expect(threeplApi.readLink).toHaveBeenCalledWith("link-secret");
    expect(window.location.hash).toBe("");
  });

  it("keeps the secret when React throws the first render away and starts again", async () => {
    let release = () => {};
    const slow = new Promise<void>((resolve) => { release = resolve; });
    function Later() { use(slow); return null; }

    await act(async () => {
      render(
        <BrowserRouter>
          <Suspense fallback={null}>
            <ThreeplApp />
            <Later />
          </Suspense>
        </BrowserRouter>,
      );
    });
    await act(async () => { release(); await slow; });

    expect(await screen.findByRole("heading", { name: "Choose your password" })).toBeTruthy();
    expect(threeplApi.readLink).toHaveBeenCalledWith("link-secret");
  });
});

describe("3PL forgot-password notice", () => {
  it("does not promise a link, because the page cannot know whether the send worked", async () => {
    window.history.replaceState(null, "", "/3pl/forgot");
    vi.spyOn(threeplApi, "forgot").mockResolvedValue({ ok: true });
    render(<BrowserRouter><ThreeplApp /></BrowserRouter>);

    const email = await screen.findByLabelText("Email");
    fireEvent.change(email, { target: { value: "aina@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /send|reset|link/i }));

    expect(await screen.findByText(/we have tried to send a reset link/i)).toBeTruthy();
    expect(screen.queryByText(/a link is on its way/i)).toBeNull();
    expect(screen.getByText(/ask your Houzs contact to send one/i)).toBeTruthy();
  });
});

describe("3PL change password", () => {
  it("a signed-in person opens the screen, saves, and keeps the new session", async () => {
    window.history.replaceState(null, "", "/3pl/password");
    sessionStorage.setItem("houzs.3pl.token", "old-session");
    vi.spyOn(threeplApi, "me").mockResolvedValue({ user: { id: 1, name: "Aina", email: "aina@example.com" }, threepl: { id: "t", name: "Carrier" } });
    const change = vi.spyOn(threeplApi, "changePassword").mockResolvedValue({ token: "new-session", expiresAt: "" });
    render(<BrowserRouter><ThreeplApp /></BrowserRouter>);

    fireEvent.change(await screen.findByLabelText("Current password"), { target: { value: "first words here" } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "other words here" } });
    fireEvent.change(screen.getByLabelText("New password again"), { target: { value: "other words here" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save new password" })); });

    expect(change).toHaveBeenCalledWith("first words here", "other words here");
    expect(sessionStorage.getItem("houzs.3pl.token")).toBe("new-session");
    expect(screen.getByText(/your password is changed/i)).toBeTruthy();
  });

  it("says why when too many wrong tries end the session", async () => {
    window.history.replaceState(null, "", "/3pl/password");
    sessionStorage.setItem("houzs.3pl.token", "old-session");
    vi.spyOn(threeplApi, "me").mockResolvedValue({ user: { id: 1, name: "Aina", email: "aina@example.com" }, threepl: { id: "t", name: "Carrier" } });
    vi.spyOn(threeplApi, "changePassword").mockRejectedValue(new ThreeplApiError("Too many attempts. Wait 15 minutes and try again.", 401));
    render(<BrowserRouter><ThreeplApp /></BrowserRouter>);

    fireEvent.change(await screen.findByLabelText("Current password"), { target: { value: "wrong words here" } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "other words here" } });
    fireEvent.change(screen.getByLabelText("New password again"), { target: { value: "other words here" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save new password" })); });

    expect(await screen.findByText(/wait 15 minutes/i)).toBeTruthy();
    expect(sessionStorage.getItem("houzs.3pl.token")).toBeNull();
  });
});
