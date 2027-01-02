import { expect, it } from "vitest";
import { cappedTable } from "./row-cap";

const at = (query: string) => `https://test.supabase.co/rest/v1/sales_invoices?${query}`;

it("names the table when an unpaged answer fills the cap", () => {
  expect(cappedTable(at("select=id"), "0-999/*")).toBe("sales_invoices");
});

it("names the table when the limit asked for is above the cap", () => {
  expect(cappedTable(at("select=id&limit=5000"), "0-999/*")).toBe("sales_invoices");
});

it("stays quiet for a page, a short answer and an empty one", () => {
  expect(cappedTable(at("select=id&offset=0&limit=1000"), "0-999/*")).toBeNull();
  expect(cappedTable(at("select=id"), "0-998/*")).toBeNull();
  expect(cappedTable(at("select=id"), "*/*")).toBeNull();
  expect(cappedTable(at("select=id"), null)).toBeNull();
});
