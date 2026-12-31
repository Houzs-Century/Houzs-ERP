import { afterEach, expect, it } from "vitest";
import { fixedOffsetTop } from "./fixedOffset";

afterEach(() => { document.body.innerHTML = ""; });

function button(transform: string) {
  document.body.innerHTML = `<div data-app-frame style="transform:${transform}"><button></button></div>`;
  const frame = document.querySelector("[data-app-frame]")!;
  frame.getBoundingClientRect = () => ({ top: 68 }) as DOMRect;
  return document.querySelector("button")!;
}

it("is the top of the app while the update bar has moved it down", () => {
  expect(fixedOffsetTop(button("translateZ(0)"))).toBe(68);
});

it("is nothing when the app is not moved, or outside the app", () => {
  expect(fixedOffsetTop(button("none"))).toBe(0);
  expect(fixedOffsetTop(document.body)).toBe(0);
});
