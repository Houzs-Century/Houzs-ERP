import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../pwa", () => ({
  onInstallAvailability: (tell: (can: boolean) => void) => { tell(true); return () => {}; },
  onOnline: () => () => {},
  promptInstall: async () => "dismissed",
  isStandalone: () => false,
}));
vi.mock("../hooks/useBranding", () => ({ useBranding: () => ({ companyName: "Houzs Century Sdn Bhd" }) }));
vi.mock("./CompanyMark", () => ({ CompanyMark: () => null }));
const { PwaBanners } = await import("./PwaBanners");

const openAt = (path: string) => render(<MemoryRouter initialEntries={[path]}><PwaBanners /></MemoryRouter>);
beforeEach(() => localStorage.clear());
afterEach(cleanup);

it("offers the ERP to staff", () => {
  openAt("/scm/sales-orders");
  expect(screen.getByRole("button", { name: "Install" })).toBeTruthy();
});

it.each(["/portal/order/q3J8vN2xT0aBcD4eFgH5iw", "/portal/case/tok", "/track"])("never offers the ERP to a customer on %s", (path) => {
  openAt(path);
  expect(screen.queryByText(/Install/)).toBeNull();
});
