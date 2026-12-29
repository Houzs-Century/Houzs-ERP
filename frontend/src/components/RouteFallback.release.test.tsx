import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChunkReloadBoundary } from "./RouteFallback";
import { holdUnsavedWork } from "../lib/unsavedWork";

const { reportClientError, BUILT, BUILD_ID } = vi.hoisted(() => {
  const built = Date.UTC(2026, 11, 28, 15, 0, 0);
  const id = built.toString(36);
  const meta = document.createElement("meta");
  meta.name = "houzs-build-id";
  meta.content = id;
  document.head.appendChild(meta);
  return { reportClientError: vi.fn(), BUILT: built, BUILD_ID: id };
});
vi.mock("../lib/errorReporter", () => ({ reportClientError }));

const KEY = "chunk-recovered-at";
const PANEL = "This page could not load part of the app.";
const mark = () => JSON.parse(sessionStorage.getItem(KEY) ?? "{}") as { waits?: number };
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function MissingFile(): never {
  throw new Error("Importing a module script failed.");
}
const page = (resetKey = "/") => <ChunkReloadBoundary resetKey={resetKey}><MissingFile /></ChunkReloadBoundary>;
const reloadedAt = (afterBuildMs: number, waits?: number) => {
  vi.setSystemTime(new Date(BUILT + afterBuildMs));
  sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now() - 2_000, buildId: BUILD_ID, kind: waits ? "soft" : "hard", waits }));
};

describe("a file missing in the first minutes of a release", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    reportClientError.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps loading and tries again every five seconds, reporting nothing", async () => {
    for (const before of [undefined, 1, 5]) {
      reloadedAt(150_000, before);
      render(page());
      expect(screen.getByLabelText("Loading page")).toBeTruthy();
      await tick(4_900);
      expect(mark().waits).toBe(before);
      await tick(200);
      expect(mark().waits).toBe((before ?? 0) + 1);
      cleanup();
    }
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it("says so after six tries", () => {
    reloadedAt(150_000, 6);
    render(page());
    expect(screen.getByText(PANEL)).toBeTruthy();
    expect(reportClientError).toHaveBeenCalledWith(expect.any(Error), "stale-chunk-persisted");
  });

  it("says so at once when the build is not new", () => {
    reloadedAt(11 * 60_000);
    render(page());
    expect(screen.getByText(PANEL)).toBeTruthy();
  });

  it("does not reload over a form being filled in", async () => {
    reloadedAt(150_000);
    const release = holdUnsavedWork();
    render(page());
    await tick(5_100);
    release();
    expect(mark().waits).toBeUndefined();
    expect(screen.getByText(PANEL)).toBeTruthy();
  });

  it("does not reload a page the reader has moved on to", async () => {
    reloadedAt(150_000);
    const view = render(page("/a"));
    view.rerender(<ChunkReloadBoundary resetKey="/b"><p>next page</p></ChunkReloadBoundary>);
    expect(screen.getByText("next page")).toBeTruthy();
    await tick(6_000);
    expect(mark().waits).toBeUndefined();
  });
});
