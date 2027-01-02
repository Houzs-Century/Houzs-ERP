import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { touch } = vi.hoisted(() => ({ touch: { is: false } }));
vi.mock("../mobile/useIsMobile", () => ({ isTouchDevice: () => touch.is }));
vi.mock("../pwa", () => ({
  onInstallAvailability: (fn: (can: boolean) => void) => { fn(true); return () => {}; },
  onOnline: (fn: (on: boolean) => void) => { fn(true); return () => {}; },
  promptInstall: vi.fn(),
  isStandalone: () => false,
}));
vi.mock("../hooks/useBranding", () => ({ useBranding: () => ({ companyCode: "DEMO", companyName: "Demo Furniture" }) }));
vi.mock("./CompanyMark", () => ({ CompanyMark: () => null }));

import { PwaBanners } from "./PwaBanners";

describe("the install card", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("is offered on a computer", async () => {
    touch.is = false;
    await act(async () => { render(<PwaBanners />); });
    expect(screen.getByRole("button", { name: /Install/ })).toBeTruthy();
  });

  it("is never offered on a phone or tablet", async () => {
    touch.is = true;
    await act(async () => { render(<PwaBanners />); });
    expect(screen.queryByRole("button", { name: /Install/ })).toBeNull();
  });
});
