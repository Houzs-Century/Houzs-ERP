import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { CUSTOMER_COLUMNS, NOTE_COLUMNS, PLACE, cutHasCustomers } from "../scripts/lib/ac-customer-columns.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MOBILE = /(?<![\w.-])(?:\+?6?0)1\d[\s-]?\d{3,4}[\s-]?\d{3,4}(?![\w.])/;
const wanted = new Set(CUSTOMER_COLUMNS);
const notes = new Set(NOTE_COLUMNS);

function customerPlaces(value, at = "", out = new Set()) {
  if (typeof value === "string") { if (MOBILE.test(value)) out.add(`${at || "text"} (phone)`); return out; }
  if (Array.isArray(value)) { for (const v of value) customerPlaces(v, at, out); return out; }
  if (value === null || typeof value !== "object") return out;
  for (const [key, v] of Object.entries(value)) {
    const fields = value[`${key}_fields`];
    if (Array.isArray(fields) && Array.isArray(v)) {
      for (const row of v) row.forEach((cell, i) => {
        if (wanted.has(fields[i]) && cell !== null && cell !== "") out.add(`${key}.${fields[i]}`);
        else if (notes.has(fields[i]) && PLACE.test(cell ?? "")) out.add(`${key}.${fields[i]} (place)`);
        else customerPlaces(cell, `${key}.${fields[i]}`, out);
      });
    } else if (wanted.has(key) && v !== null && v !== "") out.add(key);
    else if (notes.has(key) && PLACE.test(v ?? "")) out.add(`${key} (place)`);
    else customerPlaces(v, /\d{3}/.test(key) ? at : key, out);
  }
  return out;
}

describe("the tracked AutoCount cuts hold no customer details", () => {
  const files = execFileSync("git", ["ls-files", "scripts/data"], { cwd: root, encoding: "utf8" })
    .split("\n").filter((f) => f.endsWith(".json.gz"));

  it("looks at real files", () => expect(files.length).toBeGreaterThan(20));

  it.each(files)("%s", (file) => {
    const text = zlib.gunzipSync(fs.readFileSync(path.join(root, file))).toString("utf8").replace(/^\uFEFF/, "");
    expect([...customerPlaces(JSON.parse(text))]).toEqual([]);
  });

  it("finds a customer in rows, in a columnar section and inside a note", () => {
    const phone = ["012", "3456789"].join("-");
    expect([...customerPlaces([{ DocNo: "A", DebtorName: "SOMEONE" }])]).toEqual(["DebtorName"]);
    expect([...customerPlaces({ so_fields: ["DocNo", "InvAddr1"], so: [["A", "1 ROAD"]] })]).toEqual(["so.InvAddr1"]);
    expect([...customerPlaces([{ UDF_Note: `call ${phone}` }])]).toEqual(["UDF_Note (phone)"]);
  });

  it("finds a place written in a note and leaves a plain note alone", () => {
    expect([...customerPlaces([{ Remark2: "SEND TO 1 JALAN CONTOH" }])]).toEqual(["Remark2 (place)"]);
    expect([...customerPlaces({ so_fields: ["UDF_Note"], so: [["BLOCK A"], ["BALANCE ON DELIVERY"]] })]).toEqual(["so.UDF_Note (place)"]);
  });

  it("tells a full cut from an emptied one", () => {
    expect(cutHasCustomers([{ DocNo: "A", DebtorName: null, Phone1: "" }])).toBe(false);
    expect(cutHasCustomers([{ DocNo: "A", DebtorName: "SOMEONE" }])).toBe(true);
  });
});
