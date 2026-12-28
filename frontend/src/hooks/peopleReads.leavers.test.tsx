import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({
  api: {
    get: async () => ({
      people: [
        { id: 12, name: "Aina", department_name: "Operations", selectable: true },
        { id: 13, name: "Ben", department_name: "Operations", selectable: false },
      ],
    }),
  },
}));

import { usePeopleNames } from "./peopleReads";

it("someone who left keeps their name on old records and cannot be chosen", async () => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => usePeopleNames("assr"), { wrapper });
  await waitFor(() => { expect(result.current.names.get("13")).toBe("Ben"); });
  expect(result.current.people.map((p) => p.name)).toEqual(["Aina"]);
});
