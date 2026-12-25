import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { PresenceButton } from "./PresenceButton";

const person = (id: number, name: string, last_path: string | null, is_self = false) => ({
  id, name, email: `${id}@example.test`, role_name: "Storekeeper", last_seen_at: "2026-12-25 02:00:00", last_path, is_self,
});

vi.mock("../hooks/usePresence", () => ({
  usePresence: () => ({
    loading: false,
    members: [person(1, "Me Myself", "/"), person(2, "Aina Lim", "/scm/inventory"), person(3, "Ben Tan", null)]
      .map((m) => ({ ...m, is_self: m.id === 1 })),
    away: [],
  }),
}));

afterEach(cleanup);

const Where = () => <output>{useLocation().pathname}</output>;

it("shows who is online once pressed, and opens the page a teammate is on", async () => {
  render(<MemoryRouter initialEntries={["/team"]}><PresenceButton /><Where /></MemoryRouter>);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "2 teammates online" }));
  await screen.findByRole("dialog", { name: "Team activity" });
  expect(screen.queryByText("Me Myself")).toBeNull();
  expect(screen.getByText("Storekeeper")).toBeTruthy();
  fireEvent.click(screen.getByText("Aina Lim"));
  expect(screen.getByRole("status").textContent).toBe("/scm/inventory");
  expect(screen.queryByRole("dialog")).toBeNull();
});
