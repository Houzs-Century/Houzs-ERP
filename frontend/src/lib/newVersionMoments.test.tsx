import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MobilePaymentRequests } from "../mobile/MobilePaymentRequests";
import { ModalOverlay } from "../components/scm-v2/DocumentRelationshipMapModal";
import { clearTouched, isPersonBusy, shouldAskBeforeReload } from "./appBusy";
import { watchNewVersionMoments } from "./newVersionMoments";
import { correlatedFetch, stillTalkingToServer } from "./requestCorrelation";

vi.mock("../mobile/MobilePaymentRequests", () => ({
  MobilePaymentRequests: () => createElement("button", { type: "button" }, "PR-1"),
}));

describe("the new version moments", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("a record opened by a tap inside a screen keeps the person busy", () => {
    const moments = watchNewVersionMoments(() => ({ updateReady: false, version: null, reload: () => {} }), []);
    render(createElement(MobilePaymentRequests, { onBack: () => {} }));
    expect(isPersonBusy()).toBe(false);
    act(() => { fireEvent.click(screen.getByRole("button", { name: "PR-1" })); });
    expect(isPersonBusy()).toBe(true);
    clearTouched();
    expect(isPersonBusy()).toBe(false);
    moments.stop();
  });

  it("a closed dialog that stays in the page is not an open one", () => {
    const overlay = (open: boolean) => createElement(ModalOverlay, { open, onClose: () => {}, title: "Print preview", children: null });
    const view = render(overlay(false));
    expect(shouldAskBeforeReload()).toBe(false);
    expect(isPersonBusy()).toBe(false);
    view.rerender(overlay(true));
    expect(isPersonBusy()).toBe(true);
  });

  it("asks on an entry address only once something was done there", () => {
    window.history.replaceState(null, "", "/scm/sales-orders/new");
    const moments = watchNewVersionMoments(() => ({ updateReady: false, version: null, reload: () => {} }), []);
    try {
      render(createElement("button", { type: "button" }, "Add line"));
      expect(shouldAskBeforeReload()).toBe(false);
      expect(isPersonBusy()).toBe(true);
      act(() => { fireEvent.click(screen.getByRole("button", { name: "Add line" })); });
      expect(shouldAskBeforeReload()).toBe(true);
    } finally {
      moments.stop();
      window.history.replaceState(null, "", "/");
    }
  });

  it("a click in the update bar is not touching the screen", () => {
    const moments = watchNewVersionMoments(() => ({ updateReady: false, version: null, reload: () => {} }), []);
    render(createElement("div", { "data-update-bar": true }, createElement("button", { type: "button" }, "Later")));
    act(() => { fireEvent.click(screen.getByRole("button", { name: "Later" })); });
    expect(isPersonBusy()).toBe(false);
    moments.stop();
  });

  it("a driver's position report is not a save", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    await correlatedFetch("/api/scm/trips/t1/location", { method: "POST", body: "{}" });
    expect(stillTalkingToServer(performance.now())).toBe(false);
  });
});
