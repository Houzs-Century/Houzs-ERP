import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { Forbidden } from "./Forbidden";

afterEach(cleanup);

const textOf = (page: string): string => render(<MemoryRouter initialEntries={["/scm/purchase-orders"]}><Forbidden page={page} /></MemoryRouter>).container.textContent;

describe("the no-access page", () => {
  it.each([
    ["scm.sales.orders", "You can't open Sales Orders"],
    ["service_cases", "You can't open Service Cases"],
    ["projects.read / projects.write", "You can't open Projects"],
    ["no_such_key", "You can't open this page"],
  ])("names %s the way the menu does, with who to ask and a way back", (page, headline) => {
    const text = textOf(page);
    expect(text).toContain(headline);
    expect(text).toContain("Ask your manager or your system administrator");
    expect(text).toContain("Go back");
    expect(text).not.toContain(page);
    expect(text).not.toMatch(/403|\/scm\//);
  });
});
