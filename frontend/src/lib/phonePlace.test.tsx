import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPhonePlace, inMemoryOnly, readPhonePlace, savePhonePlace, useInMemoryOnly } from "./phonePlace";

describe("the phone's place across a version reload", () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  const place = { tab: "service", screen: { t: "so-detail", docNo: "SO-1" } };

  it("comes back to the same screen, at the same address, once", () => {
    savePhonePlace(place, "/");
    expect(readPhonePlace("/")).toEqual(place);
    clearPhonePlace();
    expect(readPhonePlace("/")).toBeNull();
  });

  it("is ignored at another address or long after", () => {
    savePhonePlace(place, "/");
    expect(readPhonePlace("/assr/2")).toBeNull();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 6 * 60_000);
    expect(readPhonePlace("/")).toBeNull();
  });

  it("knows what is on screen only, while it is", () => {
    function View({ open }: { open: boolean }) {
      useInMemoryOnly(open, "view");
      return null;
    }
    const view = render(<View open />);
    expect(inMemoryOnly("view")).toBe(true);
    view.rerender(<View open={false} />);
    expect(inMemoryOnly("view")).toBe(false);
  });
});
