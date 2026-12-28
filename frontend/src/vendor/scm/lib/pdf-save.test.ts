import { afterEach, describe, expect, it, vi } from "vitest";
import type { jsPDF } from "jspdf";
import { deliverPdf } from "./pdf-common";

afterEach(() => vi.restoreAllMocks());

describe("saving a PDF", () => {
  it("clicks a link that is on the page, and never asks jsPDF to save", () => {
    URL.createObjectURL = vi.fn(() => "blob:zztest");
    const clicked: { download: string; onPage: boolean }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ download: this.download, onPage: this.isConnected });
    });
    const save = vi.fn();
    const doc = { save, output: () => new Blob(["pdf"]) } as unknown as jsPDF;
    deliverPdf(doc, "ZZTEST.pdf", "save");
    expect(save).not.toHaveBeenCalled();
    expect(clicked).toEqual([{ download: "ZZTEST.pdf", onPage: true }]);
  });
});
