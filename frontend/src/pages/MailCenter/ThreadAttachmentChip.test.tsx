import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadAttachmentChip, type MailAttachment } from "./ThreadAttachmentChip";

const fetchBlobUrl = vi.fn<(path: string, typeHint?: string | null) => Promise<string>>();
const openLoadedTab = vi.fn<(load: () => Promise<string>, keepMs: number | null) => Promise<void>>();
const toastError = vi.fn();

vi.mock("../../api/client", () => ({ api: { fetchBlobUrl: (p: string, t?: string | null) => fetchBlobUrl(p, t) } }));
vi.mock("../../lib/openLoadedTab", () => ({
  openLoadedTab: (load: () => Promise<string>, keepMs: number | null) => openLoadedTab(load, keepMs),
}));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ error: toastError, success: vi.fn() }) }));

const pdf: MailAttachment = { id: "att-pdf", filename: "Quotation-2612.pdf", contentType: "application/pdf", sizeBytes: 10 * 1024 * 1024 };
const photo: MailAttachment = { id: "att-jpg", filename: "site.jpg", contentType: "image/jpeg", sizeBytes: 200 * 1024 };

beforeEach(() => {
  fetchBlobUrl.mockReset();
  openLoadedTab.mockReset();
  toastError.mockReset();
  URL.revokeObjectURL = vi.fn();
});

afterEach(cleanup);

describe("thread attachment chip", () => {
  it("does not download a PDF when the thread opens", () => {
    render(<ThreadAttachmentChip att={pdf} />);
    expect(screen.getByRole("button", { name: /Quotation-2612\.pdf/ })).toBeTruthy();
    expect(fetchBlobUrl).not.toHaveBeenCalled();
  });

  it("downloads and opens the PDF in a new tab when it is clicked", async () => {
    fetchBlobUrl.mockResolvedValue("blob:pdf");
    openLoadedTab.mockImplementation(async (load) => {
      await load();
    });
    render(<ThreadAttachmentChip att={pdf} />);
    fireEvent.click(screen.getByRole("button", { name: /Quotation-2612\.pdf/ }));
    await waitFor(() => expect(openLoadedTab).toHaveBeenCalledTimes(1));
    expect(fetchBlobUrl).toHaveBeenCalledWith("/api/mail-center/attachments/att-pdf", "application/pdf");
    expect(openLoadedTab.mock.calls[0][1]).toBe(60_000);
  });

  it("tells the person when the file cannot be opened", async () => {
    openLoadedTab.mockRejectedValue(new Error("Your browser blocked the new tab. Allow pop-ups for this site and try again."));
    render(<ThreadAttachmentChip att={pdf} />);
    fireEvent.click(screen.getByRole("button", { name: /Quotation-2612\.pdf/ }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Your browser blocked the new tab. Allow pop-ups for this site and try again."));
    expect((screen.getByRole("button", { name: /Quotation-2612\.pdf/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("still fetches a picture up front for its thumbnail", async () => {
    fetchBlobUrl.mockResolvedValue("blob:photo");
    render(<ThreadAttachmentChip att={photo} />);
    expect(fetchBlobUrl).toHaveBeenCalledWith("/api/mail-center/attachments/att-jpg", undefined);
    const img = await screen.findByRole("img", { name: "site.jpg" });
    expect(img.getAttribute("src")).toBe("blob:photo");
  });

  it("does not fetch a picture again when the thread re-reads", async () => {
    fetchBlobUrl.mockResolvedValue("blob:photo");
    const { rerender } = render(<ThreadAttachmentChip att={photo} />);
    await screen.findByRole("img", { name: "site.jpg" });
    rerender(<ThreadAttachmentChip att={{ ...photo }} />);
    expect(fetchBlobUrl).toHaveBeenCalledTimes(1);
  });
});
