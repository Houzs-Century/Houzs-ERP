import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/mobile/mobile.css"), "utf8");

const sizeOf = (html: string) => {
  document.body.innerHTML = `<div class="hz-m">${html}</div>`;
  const field = document.querySelector("input, select, textarea, [contenteditable]");
  if (!field) throw new Error("no field rendered");
  return getComputedStyle(field).fontSize;
};

describe("phone fields are 16px, so iPhone Safari does not zoom in on focus", () => {
  beforeAll(() => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
  });

  it.each([
    ["an input with no type", `<input class="fld-i">`],
    ["a text input", `<input type="text" class="fld-i">`],
    ["a native picker", `<input type="time" class="fld-i">`],
    ["the search bar", `<div class="searchbar"><input></div>`],
    ["a select", `<select class="cal-sel"></select>`],
    ["a textarea", `<textarea class="fld-i"></textarea>`],
    ["a rich-text editor", `<div contenteditable="true"></div>`],
  ])("%s", (_name, html) => {
    expect(sizeOf(html)).toBe("16px");
  });

  it.each([
    ["an input", `<input style="font-size: 12px">`],
    ["a select", `<select style="font-size: 12px"></select>`],
    ["a textarea", `<textarea style="font-size: 12px"></textarea>`],
  ])("overrides a small inline size on %s", (_name, html) => {
    sizeOf(html);
    const field = document.querySelector("input, select, textarea");
    const winning = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .filter((rule): rule is CSSStyleRule => "selectorText" in rule)
      .filter((rule) => rule.style.getPropertyPriority("font-size") === "important")
      .filter((rule) => field?.matches(rule.selectorText));
    expect(winning.map((rule) => rule.style.getPropertyValue("font-size"))).toEqual(["16px"]);
  });

  it("keeps a field that is deliberately larger", () => {
    expect(sizeOf(`<input class="fld fld-big" style="font-size: 18px">`)).toBe("18px");
  });

  it("lets fields sharing a row shrink, so a date box cannot squeeze the amount", () => {
    document.body.innerHTML = `<div class="hz-m"><label class="fld"></label></div>`;
    const label = document.querySelector("label");
    expect(label && getComputedStyle(label).minWidth).toMatch(/^0(px)?$/);
  });
});
