import { describe, expect, test } from "vitest";
import { skippedAttachmentNote } from "./mail-skipped-attachments";

describe("skippedAttachmentNote", () => {
  test("says nothing when every file was imported", () => {
    expect(skippedAttachmentNote(undefined)).toBeNull();
    expect(skippedAttachmentNote([])).toBeNull();
  });

  test("names the one file left in Gmail with its size", () => {
    expect(skippedAttachmentNote([{ filename: "drawing.pdf", sizeBytes: 9_209_806 }])).toBe(
      "1 attachment was too large to import: drawing.pdf (8.8 MB). Open this email in Gmail to get it.",
    );
  });

  test("lists several files", () => {
    expect(
      skippedAttachmentNote([
        { filename: "a.pdf", sizeBytes: 10 * 1024 * 1024 },
        { filename: "b.zip", sizeBytes: 0 },
      ]),
    ).toBe("2 attachments were too large to import: a.pdf (10.0 MB), b.zip. Open this email in Gmail to get them.");
  });
});
