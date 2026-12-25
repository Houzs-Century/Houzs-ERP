// Leave, make-up punch and overtime notices: the direct manager when they may
// decide, else the desk; the filer hears the answer. Never the requester.
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hrRequestApprovers, notifyHrRequestDecided, notifyHrRequestFiled } from "../src/services/hrRequestNotify";
import { createNoticeTables, notices, seedPerson, seedRole } from "./lib/noticeTables";
import attendanceSrc from "../src/routes/attendance.ts?raw";

const NONE = 911, LEAVE = 912, OWNER = 913, PUNCH = 914;

beforeAll(async () => {
  await createNoticeTables();
  await seedRole(NONE, []);
  await seedRole(LEAVE, ["hr.leave.approve"]);
  await seedRole(OWNER, ["*"]);
  await seedRole(PUNCH, ["hr.punch.approve"]);
  await seedPerson(9101, OWNER);          // wildcard
  await seedPerson(9102, LEAVE);          // leave desk, also a manager
  await seedPerson(9103, NONE);           // manager who may not decide
  await seedPerson(9104, NONE, 9102);     // worker under the approver
  await seedPerson(9105, NONE, 9103);     // worker under the non-approver
  await seedPerson(82, PUNCH);            // limited to employee 6
  await seedPerson(9106, NONE, 9103);
});

const ask = (kind: "leave" | "punch" | "ot", requesterId: number, employeeId = 1) =>
  hrRequestApprovers(env, { kind, companyId: 1, employeeId, requesterId });

describe("who is asked to decide", () => {
  it("the direct manager alone when they may decide", async () => {
    expect(await ask("leave", 9104)).toEqual([9102]);
  });
  it("the desk when the manager may not, and not the wildcard role", async () => {
    expect(await ask("leave", 9105)).toEqual([9102]);
  });
  it("the wildcard role only when nobody holds the permission by name", async () => {
    expect(await ask("ot", 9105)).toEqual([9101]);
  });
  it("never the requester", async () => {
    expect(await ask("leave", 9102)).toEqual([9101]);
  });
  it("a limited approver only for their own employees", async () => {
    expect(await ask("punch", 9105, 6)).toEqual([82]);
    expect(await ask("punch", 9105, 7)).toEqual([9101]);
  });
});

describe("the notices", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM announcements").run();
  });
  const dates = { from: "2027-01-03", to: "2027-01-05", times: null, claim: false };

  it("a new request names the person and dates and says where to act", async () => {
    await notifyHrRequestFiled(env, { kind: "leave", companyId: 1, requestId: 41, employeeId: 1, requesterId: 9104, employeeName: "Ali", type: "Annual Leave", dates });
    const [n] = await notices();
    expect(n.to).toEqual([9102]);
    expect(n.title).toBe("Leave to approve: Ali, 2027/01/03 to 2027/01/05");
    expect(n.body).toContain("Employees & Attendance");
    expect(n.source).toBe("hr_request:1:leave:do:41:2027-01");
  });

  it("a make-up punch names the place on a computer and on the phone", async () => {
    await notifyHrRequestFiled(env, { kind: "punch", companyId: 1, requestId: 7, employeeId: 6, requesterId: 9105, employeeName: "Ali", type: "a make-up punch", dates });
    const [n] = await notices();
    expect(n.body).toContain("Make-up Punches");
    expect(n.body).toContain("Punch In / Out, then Fix");
    expect(n.source).toBe("hr_request:1:punch:do:7:2027-01");
  });

  it("the filer is told the answer and the reason for a refusal", async () => {
    await notifyHrRequestDecided(env, { kind: "leave", companyId: 1, requestId: 41, requesterId: 9104, reviewerId: 9102, approved: false, type: "Annual Leave", dates, reason: "Stock count week" });
    const [n] = await notices();
    expect(n.to).toEqual([9104]);
    expect(n.title).toBe("Leave not approved: 2027/01/03 to 2027/01/05");
    expect(n.body).toContain("Stock count week");
    expect(n.source).toBe("hr_request:1:leave:mine:41:2027-01");
  });

  it("nobody is told about their own decision, or a request nobody filed", async () => {
    for (const requesterId of [9102, null]) {
      await notifyHrRequestDecided(env, { kind: "leave", companyId: 1, requestId: 41, requesterId, reviewerId: 9102, approved: true, type: "Annual Leave", dates, reason: null });
    }
    expect(await notices()).toEqual([]);
  });

  it("all three filing routes and all three review routes send one", () => {
    expect(attendanceSrc.match(/await notifyHrRequestFiled\(/g)).toHaveLength(3);
    expect(attendanceSrc.match(/await notifyHrRequestDecided\(/g)).toHaveLength(3);
  });
});
