// The stage tracker's rule — in particular that "Driver Info" tracks the keyed
// driver/helper (setup_crew), and that the post-dismantle "Stock In Transfer
// Record" is a late step, not a pre-event gate (owner 2026-10-27, the KL/MID
// VALLEY events stuck at "Driver Info" after the crew was keyed).
import { describe, expect, it } from "vitest";
import { PROJECT_STAGES, projectStage, setupArrangedOf, driverKeyedOf } from "./projectStage";

const idxOf = (label: string) => PROJECT_STAGES.findIndex((s) => s.label === label);
const done = (title: string) => ({ title, status: "done", review_status: null });
const approved = (title: string) => ({ title, status: "pending", review_status: "approved" });
const pending = (title: string) => ({ title, status: "pending", review_status: null });

const readyEventItems = [
  done("Blank Floorplan"),
  done("3D Design"),
  approved("Stock Out Transfer Record"),
  done("Filled Floorplan"),
  pending("Stock In Transfer Record"),
];

describe("driverKeyedOf", () => {
  it("is false for blank / empty crew", () => {
    expect(driverKeyedOf(null)).toBe(false);
    expect(driverKeyedOf("")).toBe(false);
    expect(driverKeyedOf("{}")).toBe(false);
    expect(driverKeyedOf("not json")).toBe(false);
    expect(driverKeyedOf('{"drivers":[],"helpers":[]}')).toBe(false);
    expect(driverKeyedOf('{"drivers":[{"name":"  "}]}')).toBe(false);
  });

  it("is true once a driver or helper is named (flat or per-lorry)", () => {
    expect(driverKeyedOf('{"drivers":[{"name":"Abu","phone":"012"}]}')).toBe(true);
    expect(driverKeyedOf('{"helpers":[{"name":"Ali"}]}')).toBe(true);
    expect(driverKeyedOf('{"lorry_crew":[{"plate":"WABC","drivers":[{"name":"Abu"}],"helpers":[]}]}')).toBe(true);
    expect(driverKeyedOf('{"lorry_crew":[{"plate":"WABC","drivers":[],"helpers":[]}]}')).toBe(false);
  });

  it("is true for an arranged outsourced trip, false when outsourced is off/empty", () => {
    expect(driverKeyedOf('{"drivers":[],"helpers":[],"outsourced":{"enabled":true,"entries":[{"provider":"outsource","name":"Aim","phone":"011","plate":"WUS1834"}]}}')).toBe(true);
    expect(driverKeyedOf('{"drivers":[],"helpers":[],"outsourced":{"enabled":true,"entries":[{"plate":"WUS1834"}]}}')).toBe(true);
    expect(driverKeyedOf('{"drivers":[],"helpers":[],"outsourced":{"enabled":false,"entries":[]}}')).toBe(false);
    expect(driverKeyedOf('{"drivers":[],"helpers":[],"outsourced":{"enabled":true,"entries":[]}}')).toBe(false);
  });
});

describe("projectStage — Driver Info tracks the keyed crew", () => {
  it("sits at Driver Info while no driver/helper is keyed", () => {
    const st = projectStage(readyEventItems, false, false, "2026-10-23", "2026-10-27");
    expect(st.currentIdx).toBe(idxOf("Driver Info"));
    expect(st.allDone).toBe(false);
  });

  it("clears Driver Info once the driver/helper are keyed, landing on the post-event Stock In step", () => {
    const crew = '{"lorry_crew":[{"plate":"WABC","drivers":[{"name":"Abu"}],"helpers":[{"name":"Ali"}]}]}';
    const st = projectStage(readyEventItems, setupArrangedOf(crew, null), driverKeyedOf(crew), "2026-10-23", "2026-10-27");
    expect(st.currentIdx).toBe(idxOf("Stock In"));
    expect(idxOf("Stock In")).toBeGreaterThan(idxOf("Filled Floorplan"));
  });

  it("moves a real MID VALLEY event (Filled Floorplan still pending) off Driver Info to Filled Floorplan", () => {
    const items = [
      done("Blank Floorplan"),
      approved("3D Design"),
      approved("Stock Out Transfer Record"),
      pending("Filled Floorplan"),
      pending("Stock In Transfer Record"),
    ];
    const crew = '{"drivers":[{"name":"ABD KHALID"}],"helpers":[{"name":"JAMSED"}]}';
    const st = projectStage(items, setupArrangedOf(crew, "2026-10-22T13:00"), driverKeyedOf(crew), "2026-10-23", "2026-10-28");
    expect(st.currentIdx).toBe(idxOf("Filled Floorplan"));
    expect(st.currentIdx).toBeGreaterThan(idxOf("Driver Info"));
  });

  it("reaches the final stage when the return doc is absent (pre-091 events) and the crew is keyed", () => {
    const items = readyEventItems.filter((i) => i.title !== "Stock In Transfer Record");
    const crew = '{"drivers":[{"name":"Abu"}]}';
    const st = projectStage(items, setupArrangedOf(crew, null), driverKeyedOf(crew), "2026-10-23", "2026-10-27");
    expect(st.allDone).toBe(true);
    expect(st.currentIdx).toBe(st.lastIdx);
  });
});

// The reworked 10-step flow (owner 2026-11-30): Display Floor Plan is its own
// step, and 3D + 2D are one merged step.
describe("projectStage — the 10-step flow", () => {
  it("has the expected order and SLA offsets", () => {
    expect(PROJECT_STAGES.map((s) => [s.label, s.offset])).toEqual([
      ["Floorplan", -21],
      ["Display Floor Plan", -18],
      ["Stock Out Transfer", -14],
      ["3D / 2D", -10],
      ["Driver Info", -5],
      ["Setup/Dismantle", -2],
      ["Setup Image", 0],
      ["Filled Floorplan", 3],
      ["Stock In", 9],
      ["Done", 9],
    ]);
  });

  it("sits at Display Floor Plan while its doc is pending", () => {
    const items = [done("Blank Floorplan"), pending("Display Floor Plan")];
    const st = projectStage(items, false, false, "2026-10-23", "2026-10-10");
    expect(st.currentIdx).toBe(idxOf("Display Floor Plan"));
  });

  it("3D / 2D needs every design doc present complete (N/A 2D never blocks)", () => {
    const base = [done("Blank Floorplan"), approved("Display Floor Plan"), approved("Stock Out Transfer Record")];
    // 3D approved but 2D still pending -> stays on 3D / 2D.
    const stuck = projectStage([...base, approved("3D Design"), pending("2D Design")], false, false, "2026-10-23", "2026-10-10");
    expect(stuck.currentIdx).toBe(idxOf("3D / 2D"));
    // 2D marked N/A counts as done -> clears 3D / 2D.
    const naItem = { title: "2D Design", status: "na", review_status: null };
    const cleared = projectStage([...base, approved("3D Design"), naItem], false, false, "2026-10-23", "2026-10-10");
    expect(cleared.currentIdx).toBeGreaterThan(idxOf("3D / 2D"));
  });
});
