import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { login, verifyTotpLogin, pinLogin } = vi.hoisted(() => ({
  login: vi.fn(),
  pinLogin: vi.fn(),
  verifyTotpLogin: vi.fn(),
}));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ login, verifyTotpLogin, pinLogin }) }));
vi.mock("../components/AmbientSnow", () => ({ AmbientSnow: () => null }));

import { MobileLogin } from "./MobileLogin";

afterEach(cleanup);

describe("phone two-step sign-in", () => {
  it("keeps a backup code exactly as typed, letters and dash included", async () => {
    login.mockResolvedValue({ kind: "totp", challenge: "c1" });
    verifyTotpLogin.mockResolvedValue(undefined);
    render(<MobileLogin />);
    fireEvent.change(screen.getByPlaceholderText("you@houzscentury.com"), { target: { value: "a@example.test" } });
    fireEvent.change(screen.getByPlaceholderText("••••••••"), { target: { value: "a-long-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const box = await screen.findByLabelText("Authentication code");
    fireEvent.change(box, { target: { value: "AB3D-9KMN" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() => expect(verifyTotpLogin).toHaveBeenCalledWith("c1", "AB3D-9KMN", true));
  });
});

describe("phone crew sign-in with two steps", () => {
  it("remembers as the crew tick said, not the email form's", async () => {
    pinLogin.mockResolvedValue({ kind: "totp", challenge: "c2" });
    verifyTotpLogin.mockResolvedValue(undefined);
    render(<MobileLogin />);
    fireEvent.click(screen.getByRole("button", { name: "Driver or helper? Sign in with staff code and PIN" }));
    fireEvent.change(screen.getByLabelText("Staff code"), { target: { value: "0042" } });
    fireEvent.change(screen.getByLabelText("PIN"), { target: { value: "482913" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    fireEvent.change(await screen.findByLabelText("Authentication code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() => expect(verifyTotpLogin).toHaveBeenCalledWith("c2", "123456", false));
  });
});
