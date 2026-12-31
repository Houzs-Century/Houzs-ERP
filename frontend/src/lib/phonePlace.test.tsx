import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearBrowserStorageIdentity } from "./storageIdentity";
import { clearPhonePlace, inMemoryOnly, readPhonePlace, savePhonePlace, useInMemoryOnly } from "./phonePlace";

describe("the phone's place across a version reload", () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  const place = { tab: "service", screen: { t: "so-detail", docNo: "SO-1" } };

  it("comes back to the same screen, at the same address, once", () => {
    savePhonePlace(place, "/", "7:1");
    expect(readPhonePlace("/", "7:1")).toEqual(place);
    clearPhonePlace();
    expect(readPhonePlace("/", "7:1")).toBeNull();
  });

  it("is ignored at another address or long after", () => {
    savePhonePlace(place, "/", "7:1");
    expect(readPhonePlace("/assr/2", "7:1")).toBeNull();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 6 * 60_000);
    expect(readPhonePlace("/", "7:1")).toBeNull();
  });

  it("is not given to another person or company, and sign-out drops it", () => {
    savePhonePlace(place, "/", "7:1");
    expect(readPhonePlace("/", "8:1")).toBeNull();
    expect(readPhonePlace("/", "7:2")).toBeNull();
    clearBrowserStorageIdentity();
    expect(readPhonePlace("/", "7:1")).toBeNull();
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
