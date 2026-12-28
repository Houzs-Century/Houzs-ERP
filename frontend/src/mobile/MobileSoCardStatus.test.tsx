import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SoCardCustomerLine, SoCardHeadlineStrip, SoCardPaymentRow, SoCardServiceChips, soCardServicePillStyle } from "./MobileSoCardStatus";

afterEach(cleanup);

describe("mobile SO card status pieces", () => {
  it("shows the sentence with the delivery order number on its right", () => {
    render(<SoCardHeadlineStrip headline={{ text: "DO draft, late since 12/05", tone: "red", doNumber: "HC-DO-2612-081" }} />);
    expect(screen.getByTestId("so-card-headline").textContent).toBe("DO draft, late since 12/05HC-DO-2612-081");
  });

  it("leaves the delivery order number out when there is none", () => {
    render(<SoCardHeadlineStrip headline={{ text: "Waiting for goods", tone: "grey", doNumber: null }} />);
    expect(screen.getByTestId("so-card-headline").textContent).toBe("Waiting for goods");
  });

  it("labels the customer message line", () => {
    render(<SoCardCustomerLine message={{ text: "Can't reach", tone: "red" }} />);
    expect(screen.getByTestId("so-card-customer").textContent).toBe("CUSTOMERCan't reach");
  });

  it("lists every service kind", () => {
    render(<SoCardServiceChips kinds={["Transport", "Disposal"]} />);
    expect(screen.getByTestId("so-card-service").textContent).toBe("TransportDisposal");
  });

  it("says Unpaid or Paid in a word, and gives the amounts only when partly paid", () => {
    const { unmount } = render(<SoCardPaymentRow payment={{ kind: "unpaid" }} />);
    expect(screen.getByTestId("so-card-payment").textContent).toBe("Unpaid");
    unmount();
    const paid = render(<SoCardPaymentRow payment={{ kind: "paid" }} />);
    expect(screen.getByTestId("so-card-payment").textContent).toBe("Paid");
    paid.unmount();
    render(<SoCardPaymentRow payment={{ kind: "partial", ratio: 0.3, paidSen: 174000, totalSen: 580000 }} />);
    expect(screen.getByTestId("so-card-payment").textContent).toBe("RM1,740.00 of RM5,800.00 paid");
  });

  it("keeps the SERVICE pill grey while a service line is still open", () => {
    expect(soCardServicePillStyle(true)).not.toEqual(soCardServicePillStyle(false));
    expect(soCardServicePillStyle(true).color).toContain("#236b46");
  });
});
