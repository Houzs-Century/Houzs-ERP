import { describe, expect, it } from "vitest";
import {
  ALL_TAB,
  OTHER_TAB,
  OVERVIEW_TAB,
  defaultDeptTab,
  deptTabs,
  mailboxChipLabel,
  resolveDeptTab,
  showsAllTab,
  tabMailboxAddresses,
  waitingAge,
  type TabMailbox,
} from "./mail-dept-tabs";

const box = (p: Partial<TabMailbox> & { address: string }): TabMailbox => ({ active: true, ...p });
const ops = box({ address: "ops@example.test", departmentId: 3, departmentName: "Operation Department", assignedDept: "Operation" });
const opsPerson = box({ address: "person@example.test", assignedUserName: "Person A", ownerDepartmentId: 3, ownerDepartmentName: "Operation Department" });
const sales = box({ address: "sales@example.test", departmentId: 1, departmentName: "Sales Department" });
const mgmt = box({ address: "office@example.test", assignedUserName: "Boss", ownerDepartmentId: 9, ownerDepartmentName: "Management" });
const loose = box({ address: "loose@example.test", assignedUserName: "Nobody" });
const inactive = box({ address: "old@example.test", departmentId: 5, departmentName: "Marketing Department", active: false });
const all = [opsPerson, ops, sales, mgmt, loose, inactive];

describe("Mail Center department tabs", () => {
  it("groups by department id, names without 'Department', Other last, inactive left out", () => {
    const tabs = deptTabs(all, []);
    expect(tabs.map((t) => [t.id, t.name])).toEqual([
      ["9", "Management"],
      ["3", "Operation"],
      ["1", "Sales"],
      [OTHER_TAB, "Other"],
    ]);
  });

  it("a person's mailbox sits in the same tab as the department mailbox, shared one first", () => {
    const op = deptTabs(all, []).find((t) => t.id === "3");
    expect(op?.mailboxes.map((m) => m.address)).toEqual(["ops@example.test", "person@example.test"]);
  });

  it("adds the mailbox figures per tab and keeps the oldest unanswered", () => {
    const tabs = deptTabs(all, [
      { address: "OPS@example.test", unread: 2, open: 5, oldestUnansweredAt: "2026-12-10T00:00:00Z" },
      { address: "person@example.test", unread: 1, open: 1, oldestUnansweredAt: "2026-12-02T00:00:00Z" },
      { address: "sales@example.test", unread: 0, open: 3, oldestUnansweredAt: null },
    ]);
    const op = tabs.find((t) => t.id === "3");
    expect(op).toMatchObject({ unread: 3, open: 6, oldestUnansweredAt: "2026-12-02T00:00:00Z" });
    expect(tabs.find((t) => t.id === "1")).toMatchObject({ unread: 0, open: 3, oldestUnansweredAt: null });
  });

  it("a department name falls back to the mailbox's own label when the name is missing", () => {
    expect(deptTabs([box({ address: "x@example.test", departmentId: 4, assignedDept: "Finance" })], [])[0].name).toBe("Finance");
  });

  it("defaults to the person's own department, else All, else the only tab", () => {
    const tabs = deptTabs(all, []);
    expect(defaultDeptTab(tabs, [77, 3])).toBe("3");
    expect(defaultDeptTab(tabs, [])).toBe(ALL_TAB);
    expect(defaultDeptTab(deptTabs([sales], []), [])).toBe("1");
  });

  it("All shows only with more than one department", () => {
    expect(showsAllTab(deptTabs(all, []))).toBe(true);
    expect(showsAllTab(deptTabs([sales], []))).toBe(false);
  });

  it("the URL choice is kept only when it is a real option", () => {
    const tabs = deptTabs(all, []);
    expect(resolveDeptTab("1", tabs, false, [3])).toBe("1");
    expect(resolveDeptTab("42", tabs, false, [3])).toBe("3");
    expect(resolveDeptTab(OVERVIEW_TAB, tabs, false, [3])).toBe("3");
    expect(resolveDeptTab(OVERVIEW_TAB, tabs, true, [3])).toBe(OVERVIEW_TAB);
    expect(resolveDeptTab(ALL_TAB, deptTabs([sales], []), false, [])).toBe("1");
  });

  it("a tab narrows the list to its mailboxes; All does not narrow", () => {
    const tabs = deptTabs(all, []);
    expect(tabMailboxAddresses("1", tabs)).toEqual(["sales@example.test"]);
    expect(tabMailboxAddresses(ALL_TAB, tabs)).toBeNull();
  });

  it("the row chip is the mailbox's short name", () => {
    expect(mailboxChipLabel("ops@example.test")).toBe("ops");
    expect(mailboxChipLabel("weird")).toBe("weird");
  });

  it("the waiting age reads in hours, then days", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    expect(waitingAge(null, now)).toBe("");
    expect(waitingAge("2026-12-18T11:30:00Z", now)).toBe("under an hour");
    expect(waitingAge("2026-12-18T07:00:00Z", now)).toBe("5 hours");
    expect(waitingAge("2026-12-17T12:00:00Z", now)).toBe("1 day");
    expect(waitingAge("2026-12-15T10:00:00Z", now)).toBe("3 days");
  });
});
