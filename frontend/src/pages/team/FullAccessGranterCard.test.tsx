import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const put = vi.fn();
const told = vi.fn();
const confirm = vi.fn();

vi.mock("../../api/client", () => ({ api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a) } }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: told, error: told }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: (...a: unknown[]) => confirm(...a) }) }));
vi.mock("../../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => confirm }));
vi.mock("../../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => (n: { body: string }) => told(n.body) }));

import { MobileFullAccessGranter } from "../../mobile/MobileFullAccessGranter";
import { FullAccessGranterCard } from "./FullAccessGranterCard";

const box = () => screen.findByRole<HTMLInputElement>("checkbox", { name: "May give full access" });

beforeEach(() => {
  [get, put, told, confirm].forEach((f) => f.mockReset());
  confirm.mockResolvedValue(true);
  put.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe.each([
  ["desktop", FullAccessGranterCard],
  ["phone", MobileFullAccessGranter],
])("May give full access, %s", (_where, Card) => {
  const mount = (status: object) => {
    get.mockResolvedValue({ ticked: false, hasFullAccess: true, canChange: true, ...status });
    return render(<Card userId={42} memberName="Ali" />);
  };

  it("ticks after a yes, and unticks the same way", async () => {
    mount({});
    fireEvent.click(await box());
    await waitFor(() => expect(put).toHaveBeenLastCalledWith("/api/users/42/full-access-granter", { ticked: true }));
    await waitFor(async () => expect((await box()).checked).toBe(true));
    await waitFor(async () => expect((await box()).disabled).toBe(false));
    fireEvent.click(await box());
    await waitFor(() => expect(put).toHaveBeenLastCalledWith("/api/users/42/full-access-granter", { ticked: false }));
  });

  it("writes nothing after a no", async () => {
    confirm.mockResolvedValue(false);
    mount({});
    fireEvent.click(await box());
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(put).not.toHaveBeenCalled();
    expect((await box()).checked).toBe(false);
  });

  it("keeps the old tick and says why when the save is refused", async () => {
    put.mockRejectedValue(new Error("not allowed"));
    mount({});
    fireEvent.click(await box());
    await waitFor(() => expect(told).toHaveBeenCalledWith("not allowed"));
    expect((await box()).checked).toBe(false);
  });

  it("only shows the tick to a viewer who may not change it", async () => {
    mount({ ticked: true, canChange: false });
    const b = await box();
    expect([b.checked, b.disabled]).toEqual([true, true]);
  });

  it("is hidden for a member without full access", async () => {
    const { container } = mount({ hasFullAccess: false });
    await waitFor(() => expect(get).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.textContent).toBe("");
  });

  it("says so when the tick cannot be read, and tries again", async () => {
    get.mockRejectedValueOnce(new Error("down"));
    render(<Card userId={42} memberName="Ali" />);
    const again = await screen.findByRole("button", { name: "Try again" });
    get.mockResolvedValue({ ticked: true, hasFullAccess: true, canChange: true });
    fireEvent.click(again);
    expect((await box()).checked).toBe(true);
  });
});
