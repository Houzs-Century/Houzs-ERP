import { describe, expect, it } from "vitest";
import { restoredScreen } from "./MobileApp";

const at = (screen: { t: string; key?: string }) => restoredScreen({ tab: "orders", screen });

describe("the screen put back after a version reload", () => {
  it("is the one left", () => {
    expect(at({ t: "so-detail" })).toEqual({ t: "so-detail" });
    expect(restoredScreen(null)).toBeNull();
  });

  it("is home when it can no longer open", () => {
    expect(at({ t: "a-screen-since-removed" })).toEqual({ t: "tab" });
    expect(at({ t: "module", key: "a-list-since-removed" })).toEqual({ t: "tab" });
  });
});
