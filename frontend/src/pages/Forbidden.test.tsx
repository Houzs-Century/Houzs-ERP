import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import { Forbidden } from "./Forbidden";

afterEach(cleanup);
const show = (el: React.ReactElement) => render(<MemoryRouter initialEntries={["/projects"]}>{el}</MemoryRouter>).container.textContent;

it("a closed page says whom to ask, without error numbers, right names or addresses", () => {
  const text = show(<Forbidden page="projects.finances" />);
  expect(text).toContain("This page is not open to you");
  expect(text).toContain("ask your manager or IT");
  expect(text).not.toMatch(/403|projects\.finances|\/projects|Access denied/);
});

it("an address without a page says so", () => {
  expect(show(<Forbidden kind="not-found" />)).toContain("There is no page at this address");
  expect(screen.getByRole("button", { name: "Go back" })).toBeTruthy();
});
