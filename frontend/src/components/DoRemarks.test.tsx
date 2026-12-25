import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { DoHeaderNote, DoLineRemarks } from "./DoRemarks";

afterEach(cleanup);

describe("delivery order remarks", () => {
  test("a line shows its ordered PO and SO remark", () => {
    const { container } = render(<DoLineRemarks line={{ so_remark: "DC-209 LB", so_po_numbers: ["PO-1"] }} />);
    expect(container.textContent).toBe("PO: PO-1\nRemark: DC-209 LB");
  });

  test("the header note shows, and nothing renders without one", () => {
    render(<DoHeaderNote header={{ note: "Supplier delivers direct" }} />);
    expect(screen.getByText("Supplier delivers direct")).toBeTruthy();
    cleanup();
    expect(render(<DoHeaderNote header={{}} />).container.textContent).toBe("");
  });
});
