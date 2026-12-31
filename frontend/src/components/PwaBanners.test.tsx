import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const browser = vi.hoisted(() => ({
  tellInstall: (_can: boolean) => {},
  tellOnline: (_online: boolean) => {},
  promptInstall: vi.fn(async () => "accepted" as const),
  useBranding: vi.fn(() => ({ companyName: "Houzs Century Sdn Bhd", companyCode: "HOUZS" })),
}));

vi.mock("../pwa", () => ({
  onInstallAvailability: (fn: (can: boolean) => void) => { browser.tellInstall = fn; return () => {}; },
  onOnline: (fn: (online: boolean) => void) => { browser.tellOnline = fn; return () => {}; },
  promptInstall: browser.promptInstall,
  isStandalone: () => false,
}));
vi.mock("../hooks/useBranding", () => ({ useBranding: browser.useBranding }));
vi.mock("./CompanyMark", () => ({ CompanyMark: () => null }));

import { PwaBanners } from "./PwaBanners";

beforeEach(() => { localStorage.clear(); browser.promptInstall.mockClear(); browser.useBranding.mockClear(); });
afterEach(cleanup);

test("the install card comes when the browser offers it, and installs", async () => {
  render(<PwaBanners />);
  expect(screen.queryByText("Install")).toBeNull();
  act(() => browser.tellInstall(true));
  fireEvent.click(await screen.findByText("Install"));
  expect(browser.promptInstall).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(screen.queryByText("Install")).toBeNull());
});

test("Not now closes the card and is remembered", async () => {
  const { unmount } = render(<PwaBanners />);
  act(() => browser.tellInstall(true));
  fireEvent.click(await screen.findByText("Not now"));
  expect(screen.queryByText("Install")).toBeNull();
  unmount();
  render(<PwaBanners />);
  act(() => browser.tellInstall(true));
  expect(screen.queryByText("Not now")).toBeNull();
});

test("the offline notice needs no further download", () => {
  render(<PwaBanners />);
  act(() => browser.tellOnline(false));
  expect(screen.getByRole("status").textContent).toContain("You're offline");
});

test("the company identity is asked for at start, card or no card", () => {
  render(<PwaBanners />);
  expect(browser.useBranding).toHaveBeenCalled();
});
