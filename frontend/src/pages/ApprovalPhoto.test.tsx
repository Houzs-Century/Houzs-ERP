import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { fetchBlobUrl: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));

import { ApprovalPhoto, UNSEEN, fileLine, fileSizeText, noPhotoReason, type ApprovalFile } from "./ApprovalPhoto";

const PHOTO: ApprovalFile = { name: "front.png", mime: "image/png", bytes: 245_760, image: true };
const revoke = vi.fn();

beforeEach(() => {
  api.fetchBlobUrl.mockReset();
  revoke.mockReset();
  api.fetchBlobUrl.mockResolvedValue("blob:zztest-1");
  vi.stubGlobal("URL", { ...URL, createObjectURL: () => "blob:zztest-1", revokeObjectURL: revoke });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the file line the person reads", () => {
  it("says what it is and how big in the words they use", () => {
    expect(fileSizeText(245_760)).toBe("240 KB");
    expect(fileSizeText(3 * 1024 * 1024)).toBe("3.0 MB");
    expect(fileSizeText(10)).toBe("1 KB");
    expect(fileLine(PHOTO)).toBe("front.png, PNG, 240 KB");
    expect(fileLine({ ...PHOTO, name: "p.jpg", mime: "image/jpeg" })).toBe("p.jpg, JPG, 240 KB");
    expect(fileLine({ ...PHOTO, name: "a.pdf", mime: "application/pdf", image: false })).toBe("a.pdf, PDF, 240 KB");
  });
});

describe("whose photo is shown", () => {
  it("is never fetched for a card that is not the person's own, or whose values are kept from them", async () => {
    expect(noPhotoReason({ id: "x", file: PHOTO, blocked: "money sight" })).toMatch(/needs a right you don't have/);
    expect(noPhotoReason({ id: "x", file: PHOTO, forOwner: { id: 2, name: "Someone" } })).toMatch(/only shown to the person it was proposed for/);
    expect(noPhotoReason({ id: "x", file: { ...PHOTO, image: false } })).toMatch(/not a picture/);
    expect(noPhotoReason({ id: "x", file: PHOTO })).toBe(null);
    render(<ApprovalPhoto it={{ id: "mcpx_1", file: PHOTO, blocked: "money sight" }} />);
    await screen.findByText(/needs a right you don't have/);
    expect(api.fetchBlobUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole("img")).toBe(null);
  });

  it("shows nothing at all for a card with no file", () => {
    const { container } = render(<ApprovalPhoto it={{ id: "mcpx_1" }} />);
    expect(container.textContent).toBe("");
    expect(api.fetchBlobUrl).not.toHaveBeenCalled();
  });
});

describe("the photo itself", () => {
  it("is fetched from that card's own file endpoint and shown", async () => {
    render(<ApprovalPhoto it={{ id: "mcpx_1", file: PHOTO }} />);
    const img = await screen.findByRole("img");
    expect(api.fetchBlobUrl).toHaveBeenCalledWith("/api/mcp-admin/me/approvals/mcpx_1/file", "image/png");
    expect(img.getAttribute("src")).toBe("blob:zztest-1");
    expect(img.getAttribute("alt")).toBe("The photo this change would add: front.png");
    expect(screen.getByText("File: front.png, PNG, 240 KB")).toBeTruthy();
  });

  it("tells the person not to approve what they could not see when it fails to load", async () => {
    api.fetchBlobUrl.mockRejectedValue(new Error("no"));
    render(<ApprovalPhoto it={{ id: "mcpx_1", file: PHOTO }} />);
    await screen.findByText(UNSEEN);
    expect(screen.queryByRole("img")).toBe(null);
  });

  it("gives the picture back when the card goes away", async () => {
    const { unmount } = render(<ApprovalPhoto it={{ id: "mcpx_1", file: PHOTO }} />);
    await screen.findByRole("img");
    unmount();
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:zztest-1"));
  });
});

it("a file the browser will not draw says the person has not seen it", async () => {
  api.fetchBlobUrl.mockResolvedValue("blob:zz-1");
  render(<ApprovalPhoto it={{ id: "mcp_1", file: PHOTO }} />);
  fireEvent.error(await screen.findByRole("img"));
  await screen.findByText(UNSEEN);
  expect(screen.queryByRole("img")).toBe(null);
});
