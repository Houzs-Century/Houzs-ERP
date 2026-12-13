/* G1 (owner 2026-12-09): a Service Case at the delivery stage whose method is not
   chosen yet (delivery_by null) surfaces on the board as a Pending-Schedule row and
   carries a "Method not set" marker on its Job Type cell, so staff pick own vs
   supplier. Only own-or-unchosen delivery legs are flagged; pickup / inspection and
   rows with a method never are. */
import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import { TypeChip } from "./DeliveryPlanningBoard";
import { methodNotSet } from "../lib/delivery-planning-queries";
import type { PlanningOrder } from "../lib/delivery-planning-queries";

const order = (o: Partial<PlanningOrder>): PlanningOrder => o as unknown as PlanningOrder;

describe("methodNotSet — the marker condition", () => {
  test("true only for an own/unchosen delivery leg flagged method_unset", () => {
    expect(methodNotSet(order({ row_type: "assr", job_kind: "delivery", method_unset: true }))).toBe(true);
    expect(methodNotSet(order({ row_type: "assr", job_kind: "delivery", method_unset: false }))).toBe(false);
    expect(methodNotSet(order({ row_type: "assr", job_kind: "delivery" }))).toBe(false);
    expect(methodNotSet(order({ row_type: "assr", job_kind: "customer_pickup", method_unset: true }))).toBe(false);
    expect(methodNotSet(order({ row_type: "so", job_kind: null, method_unset: true }))).toBe(false);
  });
});

describe('"Method not set" marker on the Job Type cell (G1, owner 2026-12-09)', () => {
  test("a method-less delivery leg shows the marker beside the Delivery chip", () => {
    render(<TypeChip order={order({ row_type: "assr", job_kind: "delivery", so_doc_no: "HC1234#delivery", method_unset: true })} />);
    expect(screen.getByText("Method not set")).toBeTruthy();
  });

  test("a delivery leg with a method chosen shows no marker", () => {
    render(<TypeChip order={order({ row_type: "assr", job_kind: "delivery", so_doc_no: "HC1234#delivery", method_unset: false })} />);
    expect(screen.queryByText("Method not set")).toBeNull();
  });

  test("a pickup leg never shows the marker, even if flagged", () => {
    render(<TypeChip order={order({ row_type: "assr", job_kind: "customer_pickup", so_doc_no: "HC1234#customer_pickup", method_unset: true })} />);
    expect(screen.queryByText("Method not set")).toBeNull();
  });
});
