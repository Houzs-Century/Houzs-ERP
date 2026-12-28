import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));
vi.mock("../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

import { MobileTwoFactorCard } from "./MobileTwoFactorCard";

beforeEach(() => api.get.mockReset());
afterEach(cleanup);

it("does not say two-factor is off when its status did not load, and Retry finds it on", async () => {
  api.get
    .mockRejectedValueOnce(new Error("Something went wrong on our end. Please try again."))
    .mockResolvedValue({ enabled: true, backup_codes_remaining: 8 });
  render(<MobileTwoFactorCard />);
  expect(screen.queryByText("Not enabled")).toBeNull();
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.getByRole("alert").textContent).toBe("Something went wrong on our end. Your setting is not changed.");
  expect(screen.queryByText("Not enabled")).toBeNull();
  expect(screen.queryByRole("button", { name: "Turn on two-step sign-in" })).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByText("Enabled")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("says Not enabled once the status loaded and it is off", async () => {
  api.get.mockResolvedValue({ enabled: false, backup_codes_remaining: 0 });
  render(<MobileTwoFactorCard />);
  expect(screen.getByText("Checking…")).toBeTruthy();
  expect(await screen.findByText("Not enabled")).toBeTruthy();
});
