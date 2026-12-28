import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const get = vi.hoisted(() => vi.fn());
vi.mock("../api/client", () => ({ api: { get } }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
vi.mock("../pages/team/PosPinCard", () => ({ PosPinCard: ({ canManage }: { canManage: boolean }) => <div>{canManage ? "PIN card" : "PIN card, read only"}</div> }));

import { MobilePosPin } from "./MobilePosPin";

afterEach(() => { cleanup(); vi.resetAllMocks(); });

const mount = async (userId: number, companyIds: number[], positionSlug: string) => {
  get.mockImplementation((path: string) => Promise.resolve(path === "/api/companies" ? { companies: [{ id: 2, code: "2990" }] } : { positionSlug }));
  await act(async () => { render(<MobilePosPin userId={userId} memberName="Aina" companyIds={companyIds} />); });
};

describe("POS PIN on the phone", () => {
  it("is offered for a salesperson of the POS company", async () => {
    await mount(5, [2], "sales_executive");
    expect(screen.getByText("PIN card")).toBeTruthy();
  });

  it("is not offered for another company or another job", async () => {
    await mount(5, [1], "sales_executive");
    expect(screen.queryByText(/PIN card/)).toBeNull();
    cleanup();
    await mount(5, [2], "driver");
    expect(screen.queryByText(/PIN card/)).toBeNull();
  });

  it("cannot be changed for yourself, as on desktop", async () => {
    await mount(1, [2], "sales_executive");
    expect(screen.getByText("PIN card, read only")).toBeTruthy();
  });
});
