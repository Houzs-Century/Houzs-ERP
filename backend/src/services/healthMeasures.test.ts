import { describe, expect, it } from "vitest";
import type { DB } from "../db/client";
import { readQueueFailures } from "./healthMeasures";

describe("the reasons in the list of what was not delivered", () => {
  it("carry no amount and no email address", async () => {
    const reasons = ["ZZ-1 already has a payment of RM 1,234.50 dated 2027/01/01 that looks like this one.", "Invalid to: <t@example.test>", null];
    const db = { execute: async () => reasons.map((reason) => ({ what: "x", reason, at: "2027-01-01T04:00:00Z", older: false })) } as unknown as DB;
    const page = await readQueueFailures(db, "connect_payment_pushes", 0);
    expect(page!.rows.map((r) => r.reason)).toEqual([
      "ZZ-1 already has a payment of RM [hidden] dated 2027/01/01 that looks like this one.", "Invalid to: <[email address]>", null,
    ]);
  });
});
