import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiGet, apiPost, apiPut } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }));
vi.mock("../api/client", () => ({ api: { get: apiGet, post: apiPost, put: apiPut } }));

import { VpDeliveryPhotosCard } from "./VpDeliveryPhotosCard";
import { MobileVpDeliveryPhotosCard } from "../mobile/MobileVpDeliveryPhotosCard";
import { VP_PHOTOS_PATH, vpPhotosState, type VpPhotosStatus } from "../lib/venturePortalDeliveryPhotos";

afterEach(cleanup);
beforeEach(() => {
  for (const m of [apiGet, apiPost, apiPut]) m.mockReset();
  apiPut.mockResolvedValue({ ok: true });
  apiPost.mockResolvedValue({ ok: true });
});

const photos = (over: Partial<Omit<VpPhotosStatus, "summary">> & { summary?: Partial<VpPhotosStatus["summary"]> } = {}): VpPhotosStatus => ({
  on: false, feedOn: true, url: "https://portal.example/api/erp/v1/delivery-photos", urlProblem: null, canManage: true, ...over,
  summary: { sentDeliveries: 0, sentPhotos: 0, waitingDeliveries: 76, waitingPhotos: 134, refusedDeliveries: 0, lastSentAt: null, notes: [], ...over.summary },
});
const notes: VpPhotosStatus["summary"]["notes"] = [
  { deliveryId: "do-1", doNo: "2990-DO-9999-001", outcome: "failed", note: "http 422", at: "2099-01-05T07:00:00Z" },
  { deliveryId: "do-2", doNo: "2990-DO-9999-002", outcome: "retry", note: "photo 1: http 500", at: "2099-01-05T07:00:00Z" },
  { deliveryId: "do-3", doNo: "2990-DO-9999-003", outcome: "sent", note: "photo 2: the portal did not take it (http 413)", at: "2099-01-05T07:00:00Z" },
];

describe("where the delivery photos stand", () => {
  it.each([
    ["off, with what would go", photos(), "off", "Off. Nothing is sent"],
    ["on and sending", photos({ on: true }), "wait", "76 deliveries with 134 photos waiting to be sent"],
    ["on with none waiting", photos({ on: true, summary: { sentDeliveries: 76, sentPhotos: 134, waitingDeliveries: 0, waitingPhotos: 0 } }), "good", "On. No delivery is waiting"],
    ["on with none found", photos({ on: true, summary: { waitingDeliveries: 0, waitingPhotos: 0 } }), "wait", "On. No delivered 2990 sofa with a photo was found"],
    ["on while the feed itself is off", photos({ on: true, feedOn: false }), "bad", "On, but the whole feed is off for 2990"],
    ["on with nowhere to send", photos({ on: true, url: null }), "bad", "On, but there is no address to send to"],
    ["some refused, more than the page lists", photos({ on: true, summary: { refusedDeliveries: 61, notes } }), "bad", "61 deliveries were refused by the portal"],
    ["one to take back, which has no photo", photos({ on: true, summary: { waitingDeliveries: 1, waitingPhotos: 0 } }), "wait", "1 delivery waiting to be sent"],
  ] as const)("%s", (_name, s, tone, headline) => {
    expect(vpPhotosState(s)).toMatchObject({ tone, headline });
  });

  it("says what would go before it is turned on, and what the portal holds after", () => {
    expect(vpPhotosState(photos()).detail).toBe("76 deliveries with 134 photos would be sent.");
    expect(vpPhotosState(photos({ on: true, summary: { sentDeliveries: 1, sentPhotos: 1, waitingDeliveries: 0, waitingPhotos: 0, lastSentAt: "2099-01-05T07:12:00Z" } })).detail)
      .toMatch(/^The portal holds 1 delivery with 1 photo\. Last sent /);
  });
});

describe.each([["desktop", VpDeliveryPhotosCard], ["phone", MobileVpDeliveryPhotosCard]] as const)("the card on the %s", (_surface, Card) => {
  const show = (answer: unknown) => {
    apiGet.mockImplementation(() => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Card /></QueryClientProvider>);
    return userEvent.setup();
  };

  it("turns on only after a second yes that says what photos can show", async () => {
    const user = show(photos());
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    expect(apiPut).not.toHaveBeenCalled();
    expect(screen.getByText(/an address printed by a camera app/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Keep off" }));
    expect(apiPut).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    await user.click(screen.getByRole("button", { name: "Yes, turn on" }));
    expect(apiPut).toHaveBeenCalledWith(`${VP_PHOTOS_PATH}/switch`, { on: true });
    expect((await screen.findByRole("status")).textContent).toContain("within five minutes");
  });

  it("turns off without a question, and says when sending stops", async () => {
    const user = show(photos({ on: true }));
    await user.click(await screen.findByRole("button", { name: "Turn off" }));
    expect(apiPut).toHaveBeenCalledWith(`${VP_PHOTOS_PATH}/switch`, { on: false });
    expect((await screen.findByRole("status")).textContent).toContain("within half a minute");
  });

  it("promises nothing while the whole feed is off", async () => {
    const user = show(photos({ feedOn: false, summary: { notes } }));
    expect(await screen.findByText(/^Not finished: photo 1.*once sending is on\.$/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    await user.click(screen.getByRole("button", { name: "Yes, turn on" }));
    expect((await screen.findByRole("status")).textContent).toBe("On. Nothing leaves until the whole feed is on for 2990.");
  });

  it("lists what did not go through, and sends one again", async () => {
    const user = show(photos({ on: true, summary: { notes } }));
    expect(await screen.findByText(/^Refused: http 422/)).toBeTruthy();
    expect(screen.getByText(/^Not finished: photo 1/)).toBeTruthy();
    expect(screen.getByText(/^Sent, but: photo 2/)).toBeTruthy();
    const again = screen.getAllByRole("button", { name: "Send again" });
    expect(again).toHaveLength(2);
    await user.click(again[0]!);
    expect(apiPost).toHaveBeenCalledWith(`${VP_PHOTOS_PATH}/do-1/resend`, {});
    expect((await screen.findByRole("status")).textContent).toContain("within five minutes");
    cleanup();
    await show(photos({ summary: { notes } })).click((await screen.findAllByRole("button", { name: "Send again" }))[0]!);
    expect((await screen.findByRole("status")).textContent).toContain("once sending is on");
  });

  it("shows a refused save, and offers another try when it cannot be read", async () => {
    apiPut.mockRejectedValue(new Error("no permission"));
    const user = show(photos({ on: true }));
    await user.click(await screen.findByRole("button", { name: "Turn off" }));
    expect((await screen.findByRole("status")).textContent).toBe("Not saved: no permission");
    cleanup();
    show(new Error("the ERP did not answer"));
    expect(await screen.findByText(/Could not read the delivery photos: the ERP did not answer/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(apiGet.mock.calls.length).toBeGreaterThan(2));
  });

  it("gives a person who may only look no button", async () => {
    show(photos({ canManage: false, summary: { notes } }));
    expect(await screen.findByText("Off. Nothing is sent")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});
