import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasTypedFormText, watchFields } from "./workInProgress";

let stop: () => void;

function field(html: string): HTMLInputElement {
  document.body.innerHTML = html;
  const el = document.querySelector<HTMLInputElement>("input, textarea, select");
  if (!el) throw new Error("no field");
  return el;
}
function type(el: HTMLElement, value: string) {
  fireEvent.focusIn(el);
  fireEvent.change(el, { target: { value } });
}

beforeEach(() => {
  stop = watchFields();
});
afterEach(() => {
  stop();
  document.body.innerHTML = "";
});

describe("what counts as typed when the session ends", () => {
  it.each([
    ["a form field", '<input aria-label="Customer name">'],
    ["a phone number", '<input type="tel">'],
    ["a note", "<textarea></textarea>"],
  ])("%s counts", (_name, html) => {
    const el = field(html);
    expect(hasTypedFormText()).toBe(false);
    type(el, "ZZTEST");
    expect(hasTypedFormText()).toBe(true);
    el.remove();
    expect(hasTypedFormText()).toBe(false);
  });

  it.each([
    ["a search box", '<input placeholder="Search orders">', "ZZTEST"],
    ["a filter", '<input aria-label="Filter by customer">', "ZZTEST"],
    ["a date range", '<input type="date">', "2026-12-01"],
    ["a list filter", '<select><option value="a">a</option><option value="b">b</option></select>', "b"],
  ])("%s does not", (_name, html, value) => {
    type(field(html), value);
    expect(hasTypedFormText()).toBe(false);
  });

  it("text put back as it was does not", () => {
    const el = field('<input value="Old">');
    type(el, "New");
    type(el, "Old");
    expect(hasTypedFormText()).toBe(false);
  });
});
