import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PhoneRetry, readStateOf } from "./PhoneRetry";

const first = vi.fn<() => Promise<string>>();
const second = vi.fn<() => Promise<string>>();

function Screen({ both = false }: { both?: boolean }) {
  const a = useQuery({ queryKey: ["a"], queryFn: first });
  const b = useQuery({ queryKey: ["b"], queryFn: second, enabled: both });
  const read = both ? readStateOf(a, b) : readStateOf(a);
  if (read.loading) return <p>Loading…</p>;
  if (read.failed) return <PhoneRetry text="Couldn't load the things." retrying={read.retrying} onRetry={read.retry} />;
  return <p>{a.data}</p>;
}
const open = (both = false) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Screen both={both} />
    </QueryClientProvider>,
  );
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });

afterEach(() => {
  cleanup();
  first.mockReset();
  second.mockReset();
});

describe("a phone screen that did not load", () => {
  it("shows Loading… the first time, then what failed with Retry", async () => {
    first.mockRejectedValue(new Error("HTTP 500"));
    open();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect((await button("Retry")).disabled).toBe(false);
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load the things.");
  });

  it("keeps the message in place while Retry reads again, then shows what loaded", async () => {
    let answer = (_: string) => {};
    first.mockRejectedValueOnce(new Error("HTTP 500")).mockImplementationOnce(() => new Promise((done) => { answer = done; }));
    open();
    fireEvent.click(await button("Retry"));
    expect((await button("Retrying…")).disabled).toBe(true);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Loading…")).toBeNull();
    answer("Alpha");
    expect(await screen.findByText("Alpha")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers Retry again when the second try fails too", async () => {
    first.mockRejectedValue(new Error("HTTP 500"));
    open();
    fireEvent.click(await button("Retry"));
    await waitFor(() => expect(first).toHaveBeenCalledTimes(2));
    expect((await button("Retry")).disabled).toBe(false);
  });

  it("reads only the part that failed again", async () => {
    first.mockResolvedValue("Alpha");
    second.mockRejectedValueOnce(new Error("HTTP 500")).mockResolvedValue("Beta");
    open(true);
    fireEvent.click(await button("Retry"));
    expect(await screen.findByText("Alpha")).toBeTruthy();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  });
});

it("no phone screen tells people to pull down, which reloads nothing in the phone app", () => {
  const dir = resolve(process.cwd(), "src/mobile");
  const screens = readdirSync(dir).filter((f) => f.endsWith(".tsx") && !f.includes(".test."));
  expect(screens.length).toBeGreaterThan(50);
  expect(screens.filter((f) => /pull (down|to refresh)/i.test(readFileSync(resolve(dir, f), "utf8")))).toEqual([]);
});
