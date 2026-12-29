import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { get, token } = vi.hoisted(() => ({ get: vi.fn(), token: { value: "t1" as string | null } }));
vi.mock("../api/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("../api/client")>();
  return { ...real, api: { ...real.api, get }, tokenStore: { ...real.tokenStore, get: () => token.value } };
});

beforeEach(() => {
  vi.resetModules();
  token.value = "t1";
});
afterEach(() => localStorage.clear());

async function primed(during: () => void) {
  let answer: (v: unknown) => void = () => {};
  get.mockReturnValue(new Promise((r) => { answer = r; }));
  const { primeAuthMe } = await import("./AuthContext");
  const { getBrowserStorageIdentity } = await import("../lib/storageIdentity");
  primeAuthMe();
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
