/* Owner 2026-12-10: the transporter links sat at the bottom of the Contractors
 * section and nobody found them. They are the rows of their own Transporters
 * section now; each region row offers Copy and Revoke for ITS link. */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const post = vi.hoisted(() => vi.fn(async () => ({ token: "tok" })));
vi.mock("../../api/client", () => ({ api: { post, del: vi.fn(), patch: vi.fn(), get: vi.fn() } }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn(async () => false) }) }));

import { RegionShareLinks } from "./RegionShareLinks";

describe("RegionShareLinks", () => {
  it("lists each region with its own copy and revoke actions", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } });
    render(<RegionShareLinks rows={[{ key: "sabah-sarawak", label: "Sabah & Sarawak" }]} />);
    expect(screen.getByText("Sabah & Sarawak")).toBeTruthy();
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByText("Revoke share link")).toBeTruthy();
    fireEvent.click(screen.getByText("Copy share link"));
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith("/api/region-share/sabah-sarawak/share-link"));
  });
});
