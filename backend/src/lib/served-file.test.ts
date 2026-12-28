import { describe, expect, it } from "vitest";
import { isScriptType } from "./served-file";

describe("a stored type a browser would run as a page", () => {
  it.each(["text/html", "TEXT/HTML; charset=utf-8", "image/svg+xml", "application/xhtml+xml", "image/png, text/html"])("%s", (type) => {
    expect(isScriptType(type)).toBe(true);
  });
  it.each(["image/png", "image/jpeg; q=1", "application/pdf", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "", null])("%s is only shown", (type) => {
    expect(isScriptType(type)).toBe(false);
  });
});
