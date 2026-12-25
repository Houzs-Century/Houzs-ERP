import { describe, expect, it } from "vitest";
import type { SetStateAction } from "react";
import { flipThreadRow } from "./mail-row-flip";

type Row = { id: string; starred: boolean; unread: boolean; subject: string };

function store(initial: Row[]) {
  let rows = initial;
  const seen: Row[][] = [];
  const setRows = (next: SetStateAction<Row[]>) => {
    rows = typeof next === "function" ? next(rows) : next;
    seen.push(rows);
  };
  return { setRows, get: () => rows, seen };
}

const a: Row = { id: "a", starred: false, unread: true, subject: "PO 2611-136" };
const b: Row = { id: "b", starred: true, unread: false, subject: "Quotation" };

function deferred() {
  let resolve!: (v: boolean) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<boolean>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("flipThreadRow", () => {
  it("stars the row on screen before the save answers", async () => {
    const s = store([a, b]);
    const save = deferred();
    const done = flipThreadRow(a, "starred", true, s.setRows, () => save.promise);
    expect(s.get().find((r) => r.id === "a")?.starred).toBe(true);
    save.resolve(true);
    await expect(done).resolves.toBe(true);
    expect(s.get().find((r) => r.id === "a")?.starred).toBe(true);
  });

  it("puts the row back when the save fails", async () => {
    const s = store([a, b]);
    const ok = await flipThreadRow(a, "unread", false, s.setRows, async () => false);
    expect(ok).toBe(false);
    expect(s.seen[0].find((r) => r.id === "a")?.unread).toBe(false);
    expect(s.get().find((r) => r.id === "a")?.unread).toBe(true);
  });

  it("puts the row back when the save throws", async () => {
    const s = store([a]);
    const save = deferred();
    const done = flipThreadRow(a, "starred", true, s.setRows, () => save.promise);
    save.reject(new Error("network"));
    await expect(done).resolves.toBe(false);
    expect(s.get()[0].starred).toBe(false);
  });

  it("touches only that row's field, so a reload meanwhile is kept", async () => {
    const s = store([a, b]);
    const save = deferred();
    const done = flipThreadRow(a, "starred", true, s.setRows, () => save.promise);
    s.setRows([{ ...a, starred: true, subject: "PO 2611-136 (reloaded)" }, b, { id: "c", starred: false, unread: true, subject: "New" }]);
    save.resolve(false);
    await done;
    expect(s.get().map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(s.get()[0]).toMatchObject({ starred: false, subject: "PO 2611-136 (reloaded)" });
    expect(s.get()[1]).toEqual(b);
  });
});
