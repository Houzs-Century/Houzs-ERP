/* G4 (owner 2026-12-08): a Service Case parked at the Item-Ready stage with no
   factory-trip date surfaces as a display-only `item_ready` row so it stops hiding.
   Its Job Type cell reads "Item Ready" and the board never schedules it — the row
   is read-only (isItemReadyLeg), resolved on the case, not on the board. */
import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import { TypeChip, isItemReadyLeg } from "./DeliveryPlanningBoard";
import { assrJobKindLabel } from "../lib/delivery-planning-queries";
import type { PlanningOrder } from "../lib/delivery-planning-queries";

const order = (o: Partial<PlanningOrder>): PlanningOrder => o as unknown as PlanningOrder;

describe("item_ready — the parked Item-Ready needs-a-date row (G4)", () => {
  test("isItemReadyLeg is true only for an ASSR row whose job kind is item_ready", () => {
    expect(isItemReadyLeg(order({ row_type: "assr", job_kind: "item_ready" }))).toBe(true);
    expect(isItemReadyLeg(order({ row_type: "assr", job_kind: "delivery" }))).toBe(false);
    expect(isItemReadyLeg(order({ row_type: "dp", job_kind: "item_ready" }))).toBe(false);
  });

  test("the Job Type label reads Item Ready", () => {
    expect(assrJobKindLabel("item_ready")).toBe("Item Ready");
  });

  test("the Job Type chip renders Item Ready for the parked row", () => {
    render(<TypeChip order={order({ row_type: "assr", job_kind: "item_ready", so_doc_no: "HC1234#item_ready" })} />);
    expect(screen.getByText("Item Ready")).toBeTruthy();
  });
});
