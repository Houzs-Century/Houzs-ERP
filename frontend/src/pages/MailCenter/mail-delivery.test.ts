import { describe, expect, it } from "vitest";
import { announceSent, deliveryLabel, deliveryTone } from "./mail-delivery";

describe("mail delivery copy", () => {
  it("labels a queued and a failed send, and nothing before the provider has answered", () => {
    expect(deliveryLabel("queued")).toBe("Queued, retrying");
    expect(deliveryLabel("held")).toBe("Waiting: email limit used up");
    expect(deliveryLabel("failed")).toBe("Not delivered");
    expect(deliveryLabel(null)).toBeNull();
    expect(deliveryLabel(undefined)).toBeNull();
  });

  it("says a bounce is bad and a delivery is good", () => {
    expect(deliveryLabel("bounced")).toBe("Bounced: check the address");
    expect(deliveryTone("bounced")).toBe("bad");
    expect(deliveryLabel("delivered")).toBe("Delivered");
    expect(deliveryTone("delivered")).toBe("good");
    expect(deliveryTone("queued")).toBe("waiting");
  });

  it("does not say sent when the server only queued it", () => {
    const said: string[] = [];
    const toast = { success: (m: string) => said.push(`ok ${m}`), warning: (m: string) => said.push(`warn ${m}`) };
    announceSent(toast, { queued: true }, "Reply sent.");
    announceSent(toast, { queued: true, limitReached: true }, "Reply sent.");
    announceSent(toast, { queued: false }, "Reply sent.");
    announceSent(toast, {}, "Email sent.");
    expect(said).toEqual([
      "ok Not sent yet. It is queued and will retry within 5 minutes.",
      "warn Not sent yet: the company's email limit is used up. It goes out by itself when the limit starts again.",
      "ok Reply sent.",
      "ok Email sent.",
    ]);
  });
});
