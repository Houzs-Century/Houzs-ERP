import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, test, vi } from "vitest";

const read = vi.fn(async () => ({ drivers: [], helpers: [], lorries: [] }));
vi.mock("./authed-fetch", () => ({ authedFetch: () => read() }));

const { useDrivers } = await import("./drivers-queries");
const { useHelpers } = await import("./helpers-queries");
const { useLorries } = await import("./lorries-queries");

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

describe("fleet list reads", () => {
  test("are not sent when switched off", async () => {
    const { result } = renderHook(
      () => [useDrivers({ enabled: false }), useHelpers({ enabled: false }), useLorries({ enabled: false }), useDrivers({ includeInactive: true })],
      { wrapper },
    );
    await waitFor(() => expect(result.current[3].isSuccess).toBe(true));
    expect(result.current.slice(0, 3).map((q) => q.fetchStatus)).toEqual(["idle", "idle", "idle"]);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
