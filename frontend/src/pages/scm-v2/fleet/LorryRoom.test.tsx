import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LorryRoom } from "../../../../../shared/src/lib/fleet-day/lorry-room";

const authedFetch = vi.hoisted(() => vi.fn());
vi.mock("../../../vendor/scm/lib/authed-fetch", () => ({ authedFetch }));
import { LorryRoomPanel } from "./LorryRoom";

const ROOM: LorryRoom = { lorryId: "l1", plate: "VAA1", sets: 9, stops: 5, maxSets: 10, maxStops: 6, keptSets: 0, jobsWithoutItems: 0, otherWork: false, offRoad: false };
const show = (room: LorryRoom = ROOM) => render(
  <QueryClientProvider client={new QueryClient()}>
    <LorryRoomPanel lorry={{ id: "l1", plate: "VAA1", max_sets: null, max_stops: null }} room={room} />
  </QueryClientProvider>,
);
const sent = () => JSON.parse((authedFetch.mock.calls[0]![1] as RequestInit).body as string) as unknown;

describe("LorryRoomPanel", () => {
  beforeEach(() => { authedFetch.mockReset(); authedFetch.mockResolvedValue({ lorry: {} }); });
  afterEach(cleanup);

  it("previews a changed limit at once and saves only what was changed", async () => {
    show();
    expect(screen.getByText("Room for 1 set and 1 stop")).toBeTruthy();
    fireEvent.click(screen.getByText("Change limit"));
    fireEvent.click(screen.getByLabelText("Stops a day, one less"));
    expect(screen.getByText("Full for the day")).toBeTruthy();
    expect(authedFetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(authedFetch).toHaveBeenCalledWith("/lorries/l1", expect.objectContaining({ method: "PATCH" })));
    expect(sent()).toEqual({ maxSets: null, maxStops: 5 });
  });

  it("leaves the limits alone on Cancel", () => {
    show();
    fireEvent.click(screen.getByText("Change limit"));
    fireEvent.click(screen.getByLabelText("Sets a day, one less"));
    fireEvent.click(screen.getByText("Cancel"));
    expect(screen.getByText("Room for 1 set and 1 stop")).toBeTruthy();
    expect(authedFetch).not.toHaveBeenCalled();
  });

  it("offers no sets limit on a lorry that fills by order value", () => {
    show({ ...ROOM, maxSets: null });
    fireEvent.click(screen.getByText("Change limit"));
    expect(screen.queryByLabelText("Sets a day, one more")).toBeNull();
  });
});
