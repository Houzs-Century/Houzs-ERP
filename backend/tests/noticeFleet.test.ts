// Fleet notices reach the people who act on them: a grounding breakdown goes to
// the transport desk, the reporter's direct manager and the picked people.
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { breakdownAudience } from "../src/services/fleetBreakdownNotify";
import { usersOnDeskFor } from "../src/services/permissionHolders";
import { fleetReminderDevices } from "../src/services/pushFleetReminders";
import { createNoticeTables, seedPerson, seedRole } from "./lib/noticeTables";

beforeAll(async () => {
  await createNoticeTables();
  await seedRole(921, ["fleet.write"]);
  await seedRole(922, ["fleet.read"]);
  await seedRole(923, []);
  await seedRole(924, ["*"]);
  await seedPerson(9201, 921);        // transport desk
  await seedPerson(9202, 922);        // may only look
  await seedPerson(9203, 924);        // wildcard
  await seedPerson(9204, 923);        // manager's manager
  await seedPerson(9205, 923, 9204);  // direct manager
  await seedPerson(9206, 923, 9205);  // reporter
});

const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b);

describe("breakdown audience", () => {
  it("desk, direct manager and picked people; not the reporter, not higher up", async () => {
    expect(sorted(await breakdownAudience(env, 9206, [9202, 9206]))).toEqual([9201, 9202, 9205]);
  });
  it("still reaches the desk when the reporter is unknown", async () => {
    expect(await breakdownAudience(env, null, [])).toEqual([9201]);
  });
});

describe("document renewal reminders on the phone", () => {
  const phone = (userId: number, over: Partial<{ userStatus: string; lastSentOn: string | null }> = {}) => ({
    userId, userStatus: "active", lastSentOn: null as string | null, ...over,
  });

  it("go to those who renew, not to each person who may look, nor a wildcard role", async () => {
    const desk = (await usersOnDeskFor(env, "fleet.write")).userIds;
    const due = fleetReminderDevices([phone(9201), phone(9202), phone(9203)], desk, "2027-01-03");
    expect(due.map((d) => d.userId)).toEqual([9201]);
  });

  it("skip a switched-off account and a phone already reminded today", () => {
    const due = fleetReminderDevices(
      [phone(9201, { userStatus: "disabled" }), phone(9201, { lastSentOn: "2027-01-03" })],
      [9201],
      "2027-01-03",
    );
    expect(due).toEqual([]);
  });
});
