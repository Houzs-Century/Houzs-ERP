import { afterEach, describe, expect, test, vi } from "vitest";
import {
  parseOptimizedRoute,
  optimizeRoute,
  type RouteStop,
} from "../src/scm/lib/maps";

/* Route optimisation for a delivery trip. The two things that must hold: without
   an API key NOTHING calls Google (no billing), and the parser must reorder the
   stops by Google's optimizedIntermediateWaypointIndex and attach the right per-stop ETA — an ETA
   pinned to the wrong stop is worse than no ETA. */

const stops: RouteStop[] = [
  { ref: "s1", address: "A" },
  { ref: "s2", address: "B" },
  { ref: "s3", address: "C" },
];

const env = { GOOGLE_MAPS_API_KEY: "KEY" };
function stubFetch(status: number, body: unknown) {
  const f = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", f);
  return f;
}
const sentBody = (f: ReturnType<typeof stubFetch>) => JSON.parse(String(f.mock.calls[0]![1].body));

afterEach(() => vi.unstubAllGlobals());

describe("optimizeRoute request (Routes API computeRoutes)", () => {
  test("round trip: all stops are optimised intermediates, destination = origin, no traffic", async () => {
    const f = stubFetch(200, {});
    await optimizeRoute(env, { originAddress: "Depot", stops });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://routes.googleapis.com/directions/v2:computeRoutes");
    const headers = init.headers as Record<string, string>;
    expect(headers["X-Goog-Api-Key"]).toBe("KEY");
    expect(headers["X-Goog-FieldMask"]).toBe("routes.optimizedIntermediateWaypointIndex,routes.legs.distanceMeters,routes.legs.duration");
    expect(sentBody(f)).toEqual({
      origin: { address: "Depot" }, destination: { address: "Depot" },
      intermediates: [{ address: "A" }, { address: "B" }, { address: "C" }],
      optimizeWaypointOrder: true, travelMode: "DRIVE", routingPreference: "TRAFFIC_UNAWARE", regionCode: "my",
    });
  });

  test("one-way: the last stop is the destination, not an intermediate", async () => {
    const f = stubFetch(200, {});
    await optimizeRoute(env, { originAddress: "Depot", stops, roundTrip: false });
    expect(sentBody(f)).toMatchObject({ destination: { address: "C" }, intermediates: [{ address: "A" }, { address: "B" }] });
  });

  test("nothing to reorder: no optimisation asked (stays on the Essentials tier)", async () => {
    const f = stubFetch(200, {});
    await optimizeRoute(env, { originAddress: "Depot", stops: [stops[0]!], roundTrip: false });
    expect(sentBody(f)).not.toHaveProperty("optimizeWaypointOrder");
    expect(sentBody(f)).not.toHaveProperty("intermediates");
  });
});

describe("parseOptimizedRoute — reorders by optimizedIntermediateWaypointIndex and pins the ETA", () => {
  const body = {
    routes: [{
      // Google says visit them C, A, B (indices 2,0,1), then back to depot.
      optimizedIntermediateWaypointIndex: [2, 0, 1],
      legs: [
        { distanceMeters: 1000, duration: "600s" },  // depot -> C
        { distanceMeters: 2000, duration: "900s" },  // C -> A
        { distanceMeters: 1500, duration: "300s" },  // A -> B
        { distanceMeters: 3000, duration: "1200s" }, // B -> depot (round trip)
      ],
    }],
  };

  test("stops come back in the optimised order", () => {
    const r = parseOptimizedRoute(body, stops, true);
    expect(r.ok).toBe(true);
    expect(r.stops.map((s) => s.ref)).toEqual(["s3", "s1", "s2"]);
    expect(r.stops.map((s) => s.order)).toEqual([1, 2, 3]);
  });

  test("ETA is cumulative drive time to each stop, in order", () => {
    const r = parseOptimizedRoute(body, stops, true);
    expect(r.stops[0].etaSecondsFromDepart).toBe(600);          // depot->C
    expect(r.stops[1].etaSecondsFromDepart).toBe(600 + 900);    // +C->A
    expect(r.stops[2].etaSecondsFromDepart).toBe(600 + 900 + 300);
  });

  test("the leg that ARRIVES at a stop is attached to that stop", () => {
    const r = parseOptimizedRoute(body, stops, true);
    expect(r.stops[1].legDistanceMetres).toBe(2000); // C -> A leg on stop A
    expect(r.stops[1].legDurationSeconds).toBe(900);
  });

  test("round trip totals INCLUDE the leg back to the depot", () => {
    const r = parseOptimizedRoute(body, stops, true);
    expect(r.totalDistanceMetres).toBe(1000 + 2000 + 1500 + 3000);
    expect(r.totalDurationSeconds).toBe(600 + 900 + 300 + 1200);
  });

  test("no route found is ok:false, never a garbage order", () => {
    const r = parseOptimizedRoute({}, stops, true);
    expect(r.configured).toBe(true);
    expect(r.ok).toBe(false);
    expect(r.stops).toEqual([]);
    expect(r.reason).toBe("Routes API: no route found");
  });

  test("a refused key (Routes API not enabled) is ok:false with the HTTP status", async () => {
    stubFetch(403, { error: { code: 403, status: "PERMISSION_DENIED" } });
    expect(await optimizeRoute(env, { originAddress: "Depot", stops })).toEqual({
      configured: true, ok: false, reason: "Routes API HTTP 403", stops: [], totalDistanceMetres: 0, totalDurationSeconds: 0,
    });
  });
});

describe("optimizeRoute — gated behind the key (no billing without it)", () => {
  test("no API key → configured:false and NO fetch", async () => {
    let fetched = false;
    const orig = globalThis.fetch;
    // @ts-expect-error test stub
    globalThis.fetch = async () => { fetched = true; return new Response("{}"); };
    try {
      const r = await optimizeRoute({}, { originAddress: "Depot", stops });
      expect(r.configured).toBe(false);
      expect(r.ok).toBe(false);
      expect(fetched).toBe(false); // the whole point: Google is never called
    } finally {
      globalThis.fetch = orig;
    }
  });

  test("with a key but no stops with an address → ok:false, still no fetch", async () => {
    let fetched = false;
    const orig = globalThis.fetch;
    // @ts-expect-error test stub
    globalThis.fetch = async () => { fetched = true; return new Response("{}"); };
    try {
      const r = await optimizeRoute({ GOOGLE_MAPS_API_KEY: "KEY" }, { originAddress: "Depot", stops: [{ ref: "s", address: "  " }] });
      expect(r.configured).toBe(true);
      expect(r.ok).toBe(false);
      expect(fetched).toBe(false);
    } finally {
      globalThis.fetch = orig;
    }
  });
});
