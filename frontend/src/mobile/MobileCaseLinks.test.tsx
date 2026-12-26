import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ can: vi.fn(), confirm: vi.fn(), notify: vi.fn(), del: vi.fn(), post: vi.fn() }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ can: mocks.can }) }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => mocks.confirm }));
vi.mock("../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => mocks.notify }));
vi.mock("../api/client", () => ({ api: { del: mocks.del, post: mocks.post } }));

import { MobileCaseLinks } from "./MobileCaseLinks";

beforeEach(() => { mocks.can.mockReturnValue(true); mocks.confirm.mockResolvedValue(true); mocks.post.mockResolvedValue({ token: "new" }); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const mount = (portalToken: string | null = null) => render(<MobileCaseLinks caseId={7} caseNo="ASSR/1" portalToken={portalToken} onPrint={vi.fn()} onChanged={vi.fn()} />);
const press = async (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });

describe("phone case links", () => {
  it("makes a portal link when the case has none yet", async () => {
    mount();
    await press("Portal link");
    expect(mocks.post).toHaveBeenCalledWith("/api/assr/7/track-link");
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("/portal/case/ASSR-1/new") }));
  });

  it("stops each link after a yes", async () => {
    mount("t");
    await press("Stop customer link");
    expect(mocks.del).toHaveBeenLastCalledWith("/api/assr/7/track-link");
    await press("Stop supplier link");
    expect(mocks.del).toHaveBeenLastCalledWith("/api/assr/7/supplier-link");
  });

  it("offers no stop, and no new link, without the right to edit", () => {
    mocks.can.mockReturnValue(false);
    mount();
    expect(screen.queryByRole("button", { name: /stop/i })).toBeNull();
    expect((screen.getByRole("button", { name: "Portal link" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
