import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import { Forbidden } from "./Forbidden";

afterEach(cleanup);
const show = (el: React.ReactElement) => render(<MemoryRouter initialEntries={["/scm/purchase-orders"]}>{el}</MemoryRouter>).container.textContent;

it.each([
  ["scm.sales.orders", "You can't open Sales Orders"],
  ["service_cases", "You can't open Service Cases"],
  ["projects.finances", "You can't open Project finances"],
  ["projects.read / projects.write", "You can't open Projects"],
  ["no_such_key", "This page is not open to you"],
])("a closed page (%s) is named the way the menu does, with whom to ask, and no code", (page, headline) => {
  const text = show(<Forbidden page={page} />);
  expect(text).toContain(headline);
  expect(text).toContain("ask your manager or IT");
  expect(text).toContain("Go back");
  expect(text).not.toContain(page);
  expect(text).not.toMatch(/403|\/scm\/|Access denied/);
});

it("an address without a page says so", () => {
  expect(show(<Forbidden kind="not-found" />)).toContain("There is no page at this address");
  expect(screen.getByRole("button", { name: "Go back" })).toBeTruthy();
});
