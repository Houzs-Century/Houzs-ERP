import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const { serviceConfirm } = vi.hoisted(() => ({ serviceConfirm: vi.fn() }));
vi.mock("./dialog-service", () => ({ serviceConfirm, serviceNotify: vi.fn() }));

import { AUTH_TOKEN_KEY } from "../../../lib/authToken";
import { authedFetch } from "./authed-fetch";
import { AddressNotConfirmedError, CheckedAddress, parseAddressCheck } from "./address-check";
import { ConfirmDialog } from "../components/ConfirmDialog";

const REFUSAL = {
  error: "address_needs_check", message: "x", docNo: "HC-SO-1", address: "1 Jalan A, Taman B, 43500 Semenyih",
  postcode: "40170", city: "Shah Alam", postcodes: ["43500"], oldCity: null,
};
const bodies: Array<Record<string, unknown>> = [];

beforeEach(() => {
  bodies.length = 0;
  localStorage.setItem(AUTH_TOKEN_KEY, "test-token");
  serviceConfirm.mockReset();
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    bodies.push(body);
    return body.confirmAddress === true
      ? new Response(JSON.stringify({ doNumber: "DO-1" }), { status: 201 })
      : new Response(JSON.stringify(REFUSAL), { status: 409 });
  }));
});
const convert = (extra: object = {}) =>
  authedFetch<{ doNumber: string }>("/delivery-orders-mfg/from-sos", { method: "POST", body: JSON.stringify({ picks: [], ...extra }) });

describe("an address that names another town", () => {
  test("Address is correct sends it again as confirmed", async () => {
    serviceConfirm.mockResolvedValue(true);
    expect((await convert()).doNumber).toBe("DO-1");
    expect(bodies.map((b) => b.confirmAddress)).toEqual([undefined, true]);
  });

  test("Edit address stops, naming the order", async () => {
    serviceConfirm.mockResolvedValue(false);
    const err = await convert().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AddressNotConfirmedError);
    expect((err as Error).message).toContain("HC-SO-1");
    expect(bodies).toHaveLength(1);
  });

  test("a batch is not asked order by order; the refusal comes back to be listed", async () => {
    const err = await convert({ addressCheck: "later" }).catch((e: unknown) => e) as { body?: string };
    expect(serviceConfirm).not.toHaveBeenCalled();
    expect(parseAddressCheck(err.body)?.postcodes).toEqual(["43500"]);
  });

  test("the wrong part of the address is marked, and a name split by a comma too", () => {
    const check = parseAddressCheck(JSON.stringify({ ...REFUSAL, address: "8 Jalan PETALING, JAYA 43500", oldCity: "Petaling Jaya" }))!;
    const { container } = render(<CheckedAddress check={check} />);
    expect([...container.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["PETALING, JAYA", "43500"]);
  });

  test("Edit address is the focused button, so Enter does not confirm the address", () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog title="t" confirmLabel="Address is correct, continue" cancelLabel="Edit address" preferCancel onConfirm={onConfirm} onCancel={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByText("Edit address"));
    fireEvent.click(screen.getByText("Address is correct, continue"));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
