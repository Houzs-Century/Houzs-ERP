import { describe, expect, test } from "vitest";
import type { hr_trip_rows } from "../../db/schema";
import { originOf, planningDiff, planningStateOf, rowRev, type Comparable } from "./hr-trip-planning";
import { nameIndex } from "./hr-trip-store";

type Row = typeof hr_trip_rows.$inferSelect;

const stop = (o: Partial<Comparable> = {}): Comparable => ({
  trip_date: "2026-12-01",
  doc_no: "ZZ-1",
  transfer_to: "",
  ref_no: "",
  kind: "DO",
  job_type: "DELIVERY_ORDER",
  event_type: null,
  local_total_sen: 100000,
  state: "Selangor",
  postcode: "",
  lorry_plate: "ZZ1",
  driver_1_name: "AMIR",
  driver_2_name: "",
  helper_1_name: "",
  helper_2_name: "",
  driver_1_employee_id: 1,
  driver_2_employee_id: null,
  helper_1_employee_id: null,
  helper_2_employee_id: null,
  trip_ref: "t1",
  venue_key: "",
  ...o,
});
const row = (o: Partial<Row> = {}, planning: Partial<Comparable> = {}): Row =>
  ({
    ...stop(),
    source: "PLANNING",
    hr_edited: true,
    created_at: "2026-12-02T00:00:00Z",
    updated_at: "2026-12-02T00:00:00Z",
    source_missing_at: null,
    source_kept_at: null,
    source_row: stop(planning),
    source_row_at: "2026-12-02T00:00:00Z",
    ...o,
  }) as Row;

describe("planningDiff", () => {
  test("lists each thing that says something else, old value then new", () => {
    expect(planningDiff(stop(), stop({ state: "Johor", local_total_sen: 5 }))).toEqual([
      { field: "local_total_sen", from: 100000, to: 5 },
      { field: "state", from: "Selangor", to: "Johor" },
    ]);
  });

  test("a changed name is listed once, without its employee link", () => {
    expect(planningDiff(stop(), stop({ driver_1_name: "ALI", driver_1_employee_id: 2 })).map((c) => c.field)).toEqual(["driver_1_name"]);
    expect(planningDiff(stop(), stop({ driver_1_employee_id: 2 })).map((c) => c.field)).toEqual(["driver_1_employee_id"]);
  });

  test("a row from before the job types reads as its old kind; outer spaces are no difference", () => {
    expect(planningDiff(stop({ job_type: null }), stop({ doc_no: " ZZ-1 " }))).toEqual([]);
  });

  test("the lorry run and the venue count for Setup and Dismantle only", () => {
    expect(planningDiff(stop(), stop({ trip_ref: "t2" }))).toEqual([]);
    const fair = { job_type: "SETUP", kind: "FAIR" };
    expect(planningDiff(stop(fair), stop({ ...fair, trip_ref: "t2" })).map((c) => c.field)).toEqual(["trip_ref"]);
  });
});

describe("planningStateOf", () => {
  test("same, differs, kept, gone, never compared, not from Planning", () => {
    const other = { state: "Johor" };
    expect(planningStateOf(row()).status).toBe("SAME");
    expect(planningStateOf(row({}, other))).toEqual({ status: "DIFFERS", differs: [{ field: "state", from: "Selangor", to: "Johor" }] });
    expect(planningStateOf(row({ source_kept_at: "2026-12-03T00:00:00Z" }, other)).status).toBe("KEPT");
    expect(planningStateOf(row({ source_missing_at: "2026-12-03T00:00:00Z" }, other)).status).toBe("GONE");
    expect(planningStateOf(row({ source_row: null })).status).toBe("UNREAD");
    expect(planningStateOf(row({ source: "MANUAL", source_row: null })).status).toBe("NONE");
  });

  test("a name HR retyped without its employee link is not a difference", () => {
    expect(planningStateOf(row({ driver_1_employee_id: null })).status).toBe("SAME");
  });
});

test("rowRev moves when the row, or what Planning says of it, does", () => {
  const a = row();
  expect(rowRev(row({ updated_at: "2026-12-05T00:00:00Z" }))).not.toBe(rowRev(a));
  expect(rowRev(row({ source_row_at: "2026-12-05T00:00:00Z" }))).not.toBe(rowRev(a));
  expect(rowRev(row({ source_missing_at: "2026-12-05T00:00:00Z" }))).not.toBe(rowRev(a));
});

test("a row names the kind of record it was read from", () => {
  const from = (source: Row["source"], source_ref: string | null) => originOf({ source, source_ref });
  expect(from("PLANNING", "do:1")).toBe("DO");
  expect(from("PLANNING", "project:42:SETUP:1")).toBe("PROJECT");
  expect(from("PLANNING", "21909b6e")).toBe("JOB");
  expect(from("SHEET", "3")).toBeNull();
  expect(from("MANUAL", null)).toBeNull();
});

describe("two spellings of one person (owner 2026-12-26)", () => {
  const who = nameIndex([
    { id: 3, empNo: "ZZ3", name: "Zed Md Tester", tripNames: null, userId: null, joinDate: null, resignedOn: null, fleetNames: [] },
    { id: 4, empNo: "ZZ4", name: "Other Tester", tripNames: null, userId: null, joinDate: null, resignedOn: null, fleetNames: [] },
  ]);
  const typed = { helper_1_name: "Zed Md Tester", helper_1_employee_id: null };

  test("HR's spelling and the source's are the same when both are one employee", () => {
    expect(planningStateOf(row(typed, { helper_1_name: "MD ZED TESTER", helper_1_employee_id: 3 }), who)).toEqual({ status: "SAME", differs: [] });
    expect(planningStateOf(row(typed, { helper_1_name: "MD ZED TESTER" }), who).status).toBe("SAME");
  });

  test("another employee, a name nobody goes by and an empty seat still differ", () => {
    for (const helper_1_name of ["Other Tester", "zed", ""]) expect(planningStateOf(row(typed, { helper_1_name }), who).differs.map((d) => d.field), helper_1_name).toEqual(["helper_1_name"]);
    expect(planningStateOf(row({ helper_1_name: "ZZ A" }, { helper_1_name: "ZZ B" }), who).status).toBe("DIFFERS");
  });

  test("another thing that differs on the same row is still listed", () => {
    expect(planningStateOf(row(typed, { helper_1_name: "MD ZED TESTER", state: "Johor" }), who).differs.map((d) => d.field)).toEqual(["state"]);
  });
});
