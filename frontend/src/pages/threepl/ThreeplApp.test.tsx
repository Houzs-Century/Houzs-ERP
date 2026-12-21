import { Suspense, use } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { ThreeplApp } from "./ThreeplApp";
import { threeplApi } from "./api";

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
