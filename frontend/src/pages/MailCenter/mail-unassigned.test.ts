import { describe, expect, it } from "vitest";
import { heldMailText, mailErrorText, parseAssignee } from "./mail-unassigned";

describe("heldMailText", () => {
  it("names the threads and how many nobody has opened", () => {
    expect(heldMailText({ threads: 240, unread: 238 })).toBe("240 threads, 238 unread");
    expect(heldMailText({ threads: 1, unread: 1 })).toBe("1 thread, 1 unread");
    expect(heldMailText({ threads: 3, unread: 0 })).toBe("3 threads, all opened");
  });
});

describe("parseAssignee", () => {
  const people = [{ id: 7, name: "Aina" }];

  it("reads a department and a person", () => {
    expect(parseAssignee("dept:Operation", people)).toEqual({ kind: "dept", dept: "Operation" });
    expect(parseAssignee("person:7", people)).toEqual({ kind: "person", userId: 7, userName: "Aina" });
  });

  it("refuses an empty pick and a person who is not on the list", () => {
    expect(parseAssignee("", people)).toBeNull();
    expect(parseAssignee("dept:", people)).toBeNull();
    expect(parseAssignee("person:99", people)).toBeNull();
  });
});

describe("mailErrorText", () => {
  it("drops the status prefix and falls back when there is no message", () => {
    expect(mailErrorText(new Error("409: address already exists"), "fallback")).toBe("address already exists");
    expect(mailErrorText(null, "fallback")).toBe("fallback");
  });
});
