import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { AuthUser } from "../types";

const h = vi.hoisted(() => ({ paths: [] as string[] }));

vi.mock("../api/client", async (original) => ({
  ...(await original<typeof import("../api/client")>()),
  api: {
    get: async (path: string) => {
      h.paths.push(path);
      return { projects: [], tasks: [], data: [] };
    },
  },
}));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ pageAccess: () => "view", user: null }) }));
vi.mock("../hooks/useBranding", () => ({ useBranding: () => ({ companyCode: "HOUZS", companyName: "Houzs Century" }) }));

import { queryClient } from "../lib/queryClient";
import { startCalendarEarly } from "./calendarMonth";
import { opensOnCalendar } from "./firstTab";
import { MobileCalendar } from "./MobileCalendar";

const DECEMBER = "/api/projects/calendar/events?from=2026-12-01&to=2026-12-31";
const helper: AuthUser = {
  id: 7,
  email: "helper@example.com",
  name: "Helper",
  role_id: 5,
  role_name: "Helper",
  status: "active",
  permissions: ["projects.read"],
  scm_l2_configured: true,
  page_access: { projects: "view", "projects.calendar": "view", "scm.transportation": "view" },
};
const eventReads = () => h.paths.filter((path) => path.startsWith("/api/projects/calendar/events"));

beforeEach(() => {
  h.paths.length = 0;
  queryClient.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T17:30:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("who the phone app opens on Calendar for", () => {
  it("crew with no Orders and no Service", () => {
    expect(opensOnCalendar(helper)).toBe(true);
  });

  it.each<[string, Partial<AuthUser>]>([
    ["a person with Orders", { page_access: { ...helper.page_access, "scm.sales.orders": "view" } }],
    ["a person whose Orders come from the older scm.access permission", { permissions: ["scm.access"], scm_l2_configured: false, page_access: { "projects.calendar": "view" } }],
    ["a person with Service", { permissions: ["service_cases.read"], page_access: { ...helper.page_access, service_cases: "view", "service_cases.cases": "view" } }],
    ["an administrator", { permissions: ["*"] }],
    ["a person without Calendar", { page_access: { projects: "view" } }],
    ["a person who must first change the password", { password_change_required: true }],
  ])("not %s", (_who, change) => {
    expect(opensOnCalendar({ ...helper, ...change })).toBe(false);
  });
});

describe("the early start of the phone Calendar", () => {
  it("asks for the Malaysian month, and the page joins that request", async () => {
    await startCalendarEarly(helper);
    expect(eventReads()).toEqual([DECEMBER]);

    render(<QueryClientProvider client={queryClient}><MobileCalendar /></QueryClientProvider>);
    expect(screen.getByText("December 2026")).toBeTruthy();
    await waitFor(() => expect(h.paths).toContain("/api/projects/organizers"));
    expect(eventReads()).toEqual([DECEMBER]);
  });

  it("asks for nothing when the app opens on another tab", () => {
    expect(startCalendarEarly({ ...helper, permissions: ["*"] })).toBeUndefined();
    expect(h.paths).toEqual([]);
  });
});
