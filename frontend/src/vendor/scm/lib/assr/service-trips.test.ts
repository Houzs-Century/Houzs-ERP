import { describe, expect, test } from "vitest";
import { crewLine, serviceTripsOf } from "./service-trips";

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

  test("driver, helper 1 and helper 2 each keep their own phone, and the trip keeps its POD", () => {
    const [trip] = serviceTripsOf(
      {
        service_trips: [
          {
            leg_type: "delivery", seq: 1, status: "completed", actual_date: "2026-12-01",
            driver: "Driver A", driver_phone: "000", helper_1: "Helper B", helper_1_phone: "222", helper_2: "Helper D", helper_2_phone: null,
            helpers: ["Helper B", "Helper D"],
            pod: { departed_at: "2026-12-01T01:00:00Z", arrived_at: null, completed_at: "2026-12-01T03:00:00Z", notes: "Left with guard", photo_keys: ["pod/a.jpg"] },
          },
        ],
      },
      day,
    );
    expect(trip).toMatchObject({ driverPhone: "000", helper1: "Helper B", helper1Phone: "222", helper2: "Helper D", helper2Phone: null });
    expect(trip.pod).toEqual({ departedAt: "2026-12-01T01:00:00Z", arrivedAt: null, completedAt: "2026-12-01T03:00:00Z", notes: "Left with guard", photoKeys: ["pod/a.jpg"] });
    expect(crewLine(trip.helper1, trip.helper1Phone)).toBe("Helper B · 222");
    expect(crewLine(trip.helper2, trip.helper2Phone)).toBe("Helper D");
    expect(crewLine(null, null)).toBeNull();
  });

  test("a payload from before helper fields still fills Helper 1 and 2 from the list; no POD is null", () => {
    const [trip] = serviceTripsOf({ service_trips: [{ leg_type: "delivery", seq: 1, driver: "Driver A", helpers: ["Helper B", "Helper D"] }] }, day);
    expect([trip.helper1, trip.helper2, trip.pod]).toEqual(["Helper B", "Helper D", null]);
  });
});
