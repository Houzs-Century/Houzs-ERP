import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MobilePaymentRequests } from "../mobile/MobilePaymentRequests";
import { clearTouched, isPersonBusy } from "./appBusy";
import { watchNewVersionMoments } from "./newVersionMoments";
import { correlatedFetch, savingOrJustSaved } from "./requestCorrelation";

vi.mock("../mobile/MobilePaymentRequests", () => ({
  MobilePaymentRequests: () => createElement("button", { type: "button" }, "PR-1"),
}));

describe("the new version moments", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("a record opened by a tap inside a screen keeps the person busy", () => {
    const moments = watchNewVersionMoments(() => ({ updateReady: false, version: null, reload: () => {} }));
    render(createElement(MobilePaymentRequests, { onBack: () => {} }));
    expect(isPersonBusy()).toBe(false);
    act(() => { fireEvent.click(screen.getByRole("button", { name: "PR-1" })); });
    expect(isPersonBusy()).toBe(true);
    clearTouched();
    expect(isPersonBusy()).toBe(false);
    moments.stop();
  });

  it("a driver's position report is not a save", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    await correlatedFetch("/api/scm/trips/t1/location", { method: "POST", body: "{}" });
    expect(savingOrJustSaved(performance.now())).toBe(false);
  });
});
