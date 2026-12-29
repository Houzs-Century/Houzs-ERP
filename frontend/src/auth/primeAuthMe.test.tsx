import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const { get, token } = vi.hoisted(() => ({ get: vi.fn(), token: { value: "t1" as string | null } }));
vi.mock("../api/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("../api/client")>();
  return { ...real, api: { ...real.api, get }, tokenStore: { ...real.tokenStore, get: () => token.value } };
});

beforeEach(() => {
  vi.resetModules();
  token.value = "t1";
});
afterEach(() => { cleanup(); localStorage.clear(); });

async function primed(during: () => void) {
  let answer: (v: unknown) => void = () => {};
  get.mockReturnValue(new Promise((r) => { answer = r; }));
  const { primeAuthMe } = await import("./AuthContext");
  const { getBrowserStorageIdentity } = await import("../lib/storageIdentity");
  void primeAuthMe();
  during();
  answer({ user: { id: 7 } });
  await vi.dynamicImportSettled();
  return getBrowserStorageIdentity();
}

test("the user is known as soon as the head-start answer lands, before the app is drawn", async () => {
  expect(await primed(() => {})).toMatchObject({ userId: 7 });
});

test("an answer for a session that has since ended names nobody", async () => {
  expect(await primed(() => { token.value = null; })).toBeNull();
});

test.each([["t1", 7, "orders of user 7"], ["t2", 8, undefined]])(
  "opening the page on session %s as user %i leaves early orders: %s",
  async (session, userId, left) => {
    await primed(() => {});
    const { AuthProvider } = await import("./AuthContext");
    const { getBrowserStorageIdentity } = await import("../lib/storageIdentity");
    const { queryClient } = await import("../lib/queryClient");
    queryClient.setQueryData(["delivery-planning"], "orders of user 7");
    token.value = session;
    get.mockImplementation(async (path: string) => (path.endsWith("/me") ? { user: { id: userId } } : { has_users: true }));
    const { findByText } = render(<AuthProvider><p>page</p></AuthProvider>);
    await findByText("page");
    await waitFor(() => expect(getBrowserStorageIdentity()?.userId).toBe(userId));
    expect(queryClient.getQueryData(["delivery-planning"])).toBe(left);
  },
);
