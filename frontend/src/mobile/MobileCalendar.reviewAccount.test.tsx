import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { REVIEW_ROLE } from "./reviewAccount";

const h = vi.hoisted(() => ({ role: "" }));

vi.mock("../api/client", () => ({
  api: {
    get: async (path: string) =>
      path.startsWith("/api/projects/calendar/events")
        ? {
            projects: [{ id: 7, code: "DEMO-EVENT-1", name: "Demo Furniture Fair", start_date: "2026-12-01", end_date: "2026-12-03" }],
            tasks: [],
          }
        : { data: [] },
  },
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ pageAccess: () => "view", user: { role_name: h.role } }),
}));
vi.mock("../hooks/useBranding", () => ({ useBranding: () => ({ companyCode: "DEMO", companyName: "Demo" }) }));

import { MobileCalendar } from "./MobileCalendar";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T04:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function tapEvent(role: string) {
  h.role = role;
  const onOpenProject = vi.fn();
  const { container } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileCalendar onOpenProject={onOpenProject} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(container.querySelector(".cal-bar")).toBeTruthy());
  fireEvent.click(container.querySelector(".cal-bar")!);
  fireEvent.click(container.querySelector(".cal-daynum.has-ev")!);
  fireEvent.click(container.querySelector(".sheet .card")!);
  return onOpenProject;
}

describe("phone calendar event tap", () => {
  it("opens no project for the review account", async () => {
    expect(await tapEvent(REVIEW_ROLE)).not.toHaveBeenCalled();
  });

  it("opens the project for everyone else", async () => {
    expect((await tapEvent("Sales")).mock.calls).toEqual([[7], [7]]);
  });
});
