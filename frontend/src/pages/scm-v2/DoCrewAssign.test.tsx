import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

const mutate = vi.fn();
vi.mock("../../vendor/scm/lib/delivery-planning-queries", () => ({ useAssignDoCrew: () => ({ mutate, isPending: false }) }));
vi.mock("../../vendor/scm/lib/drivers-queries", () => ({ useDrivers: () => ({ data: [{ id: "d1", name: "ALI", active: true }] }) }));
vi.mock("../../vendor/scm/lib/helpers-queries", () => ({ useHelpers: () => ({ data: [{ id: "h1", name: "ABU" }] }) }));
vi.mock("../../vendor/scm/lib/lorries-queries", () => ({ useLorries: () => ({ data: [{ id: "l1", plate: "VBA 1234" }] }) }));

import { DoCrewAssign, crewBody } from "./DoCrewAssign";

describe("Assign crew on a delivery order, draft or not (owner 2026-12-08)", () => {
  it("an empty pick clears the seat", () => {
    expect(crewBody({ driver1Id: "d1", helper1Id: "", helper2Id: "", lorryId: "l1" }))
      .toEqual({ driver1Id: "d1", helper1Id: null, helper2Id: null, lorryId: "l1" });
  });

  it("saves the picked driver and lorry to the DO crew, starting from what the DO already has", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DoCrewAssign doId="do-1" driverId={null} crew={{ driver_1_id: "d1", lorry_id: "l1" }} onClose={() => {}} />
      </QueryClientProvider>,
    );
    expect((screen.getByLabelText("Driver") as HTMLInputElement).value).toBe("ALI");
    expect((screen.getByLabelText("Lorry") as HTMLInputElement).value).toBe("VBA 1234");
    fireEvent.click(screen.getByText("Save crew"));
    expect(mutate).toHaveBeenCalledWith(
      { doId: "do-1", driver1Id: "d1", helper1Id: null, helper2Id: null, lorryId: "l1" },
      expect.anything(),
    );
  });
});
