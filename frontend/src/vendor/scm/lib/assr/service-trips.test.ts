import { describe, expect, test } from "vitest";
import { serviceTripsOf } from "./service-trips";

const day = (d: string) => d.split("-").join("/");

describe("serviceTripsOf", () => {
  test("a completed delivery shows its crew and a dated history", () => {
    const [trip] = serviceTripsOf(
      {
        service_trips: [
          {
            leg_type: "delivery", seq: 1, requested_date: "2026-09-27", sched_date: "2026-09-29", actual_date: "2026-09-29",
            cancelled_at: null, time_range: "10am-12pm", status: "completed", trip_no: "TRP-2609-014", trip_date: "2026-09-29",
            driver: "Driver A", helpers: ["Helper B"], lorry: "ABC 1234",
          },
        ],
      },
      day,
    );
    expect(trip).toMatchObject({
      title: "Delivery", statusLabel: "Completed", date: "2026-09-29", tripNo: "TRP-2609-014",
      driver: "Driver A", helpers: ["Helper B"], lorry: "ABC 1234", timeRange: "10am-12pm",
    });
    expect(trip.history).toEqual([
      "2026/09/27 - Delivery requested.",
      "2026/09/29 - Delivery scheduled.",
      "2026/09/29 - Delivery completed.",
      "Delivery handled by: Driver A, Helper B.",
    ]);
  });

  test("a repeated trip is numbered and keeps its own crew", () => {
    const trips = serviceTripsOf(
      {
        serviceTrips: [
          { legType: "customer_pickup", seq: 1, status: "completed", actualDate: "2026-12-01", driver: "Driver A", helpers: [] },
          { legType: "customer_pickup", seq: 2, status: "scheduled", schedDate: "2026-12-10", driver: "Driver C", helpers: [], lorry: "XYZ 9" },
        ],
      },
      day,
    );
    expect(trips.map((t) => [t.title, t.statusLabel, t.driver, t.date])).toEqual([
      ["Pickup", "Completed", "Driver A", "2026-12-01"],
      ["Pickup #2", "Scheduled", "Driver C", "2026-12-10"],
    ]);
  });

  test("a requested trip with no crew yet reads as pending, without a handled-by line", () => {
    const [trip] = serviceTripsOf({ service_trips: [{ leg_type: "inspection", seq: 1, requested_date: "2026-12-12", status: "pending", helpers: [] }] }, day);
    expect(trip.statusLabel).toBe("Pending date");
    expect(trip.driver).toBeNull();
    expect(trip.history).toEqual(["2026/12/12 - Inspection requested."]);
  });

  test("a case without the enrichment has no trips", () => {
    expect(serviceTripsOf({}, day)).toEqual([]);
    expect(serviceTripsOf(null, day)).toEqual([]);
  });
});
