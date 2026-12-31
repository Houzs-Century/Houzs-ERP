import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 1, name: "Test", email: "t@example.com", permissions: ["*"] },
    can: () => true,
    pageAccess: () => "full",
  }),
}));
vi.mock("../hooks/useTodoCount", () => ({ useTodoCount: () => ({ total: 3, system: 0 }) }));

import { MobileTabBar } from "./MobileTabBar";

function Address() {
  return <output>{useLocation().pathname}</output>;
}

afterEach(cleanup);

describe("the menu of the bottom bar", () => {
  it("arrives when it is opened, goes to the page chosen, and closes", async () => {
    render(<MemoryRouter initialEntries={["/scm/sales-orders"]}><MobileTabBar /><Address /></MemoryRouter>);
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const menu = await screen.findByRole("dialog", { name: "Menu" });
    fireEvent.click([...menu.querySelectorAll("button")].find((b) => b.textContent.startsWith("Notifications"))!);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("/notifications");
  });
});
