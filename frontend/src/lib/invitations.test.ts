import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
vi.mock("../api/client", () => ({ api: { post } }));
const { copyNewInviteLink } = await import("./invitations");

const inv = { id: 5, email: "zztest@test.local" };
const LINK = "https://erp.test/invite/zz-secret";
const writeText = vi.fn();

describe("Copy Link on a pending invitation", () => {
  beforeEach(() => {
    post.mockReset().mockResolvedValue({ invite_url: LINK });
    writeText.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
  });

  it("copies a new link and says the earlier one stopped working", async () => {
    const r = await copyNewInviteLink(inv);
    expect(post).toHaveBeenCalledWith("/api/users/invitations/5/link");
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(r).toEqual({ ok: true, text: expect.stringContaining("no longer works") });
  });

  it("says so when the copy is refused, without showing the link", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const r = await copyNewInviteLink(inv);
    expect(r.ok).toBe(false);
    expect(r.text).toContain("Resend");
    expect(r.text).not.toContain(LINK);
  });

  it("shows the ERP's own reason", async () => {
    post.mockRejectedValue(new Error("Invitation has expired"));
    expect(await copyNewInviteLink(inv)).toEqual({ ok: false, text: "Invitation has expired" });
    expect(writeText).not.toHaveBeenCalled();
  });
});
