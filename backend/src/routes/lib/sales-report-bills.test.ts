import { describe, expect, test } from "vitest";
import {
  canSaveSalesReport,
  eventPeopleEmailsSql,
  collectReport,
  isSalesReportNote,
  indexOrdersByToken,
  matchBill,
  matchBills,
  renameRef,
  resolveAttendee,
  summarizeBills,
  type AttendeeRow,
  type BillRow,
  type NoteRow,
  type OrderRow,
} from "./sales-report-bills";

const order = (over: Partial<OrderRow> & { doc_no: string }): OrderRow => ({
  project_id: 344, status: "CONFIRMED", customer_so_no: null, ref: null, salesperson_id: "staff-j",
  local_total_sen: 650000, total_revenue_sen: 650000, ...over,
});
const bill = (over: Partial<BillRow> & { line: number; ref_token: string }): BillRow => {
  const { line, ...rest } = over;
  return {
    key: `1:${line}`, ref_raw: over.ref_token, amount_sen: 100000, extra_sen: null, extra_tag: null, salesperson_name: null,
    report_date: null, source_activity_id: 1, created_at: null, ...rest,
  };
};
const ATTENDEES: AttendeeRow[] = [
  { sales_rep_id: 11, rep_name: "Jason Lee", user_name: "Jason Lee", rep_user_id: 101 },
  { sales_rep_id: 12, rep_name: "Melvin Tan", user_name: null, rep_user_id: 102 },
  { sales_rep_id: 13, rep_name: "Mei Ting", user_name: "Mei Ting Wong", rep_user_id: 103 },
  { sales_rep_id: 14, rep_name: "Shi Ting", user_name: null, rep_user_id: 104 },
];

describe("canSaveSalesReport", () => {
  test("the Owner position and the two named accounts, nobody else outside the open Sales tiers", () => {
    expect(canSaveSalesReport({ position_name: "Owner", email: "hello@houzscentury.com" }, null)).toBe(true);
    expect(canSaveSalesReport({ position_name: "Managing Director", email: "WeiSiang329@gmail.com" }, null)).toBe(true);
    expect(canSaveSalesReport({ position_name: "Operation Executive", email: "ummuaimanlm@gmail.com" }, null)).toBe(true);
    expect(canSaveSalesReport({ position_name: "Super Admin", email: "nico@houzs.com" }, null)).toBe(false);
    expect(canSaveSalesReport({ position_name: "Finance Executive", email: "fin@houzs.com" }, null)).toBe(false);
    expect(canSaveSalesReport(null, null)).toBe(false);
  });
  test("every Sales Director (position OR role) passes on every event; a Sales Person only where they stand", () => {
    // Sales Director by position
    expect(canSaveSalesReport({ position_name: "Sales Director", role_name: "Sales Director", email: "yzhe212@gmail.com" }, null)).toBe(true); // Peter
    expect(canSaveSalesReport({ position_name: "Sales Director", role_name: null, email: "anothersd@houzs.com" }, null)).toBe(true);
    expect(canSaveSalesReport({ position_name: "Sales Manager", role_name: "Sales Director", email: "sm@houzs.com" }, null)).toBe(true);
    // A Sales Person is no longer in on every event: only as Sales Attending or PIC of the event asked about.
    expect(canSaveSalesReport({ position_name: "Sales Executive", role_name: "Sales Person", email: "jason@houzs.com" }, null)).toBe(false);
    expect(canSaveSalesReport({ position_name: "Sales Executive", role_name: "Sales Person", email: "jason@houzs.com" }, new Set(["other@houzs.com"]))).toBe(false);
    expect(canSaveSalesReport({ position_name: "Sales Executive", role_name: "Sales Person", email: "Jason@houzs.com" }, new Set(["jason@houzs.com"]))).toBe(true);
    // Vivian by her named account, on every event, like Ummu — not by Super Admin.
    expect(canSaveSalesReport({ position_name: "Super Admin", role_name: "Super Admin", email: "VianWaiMan@gmail.com" }, null)).toBe(true);
    expect(canSaveSalesReport({ position_name: "Sales Executive", role_name: "Position Preview", email: "newjoiner@houzs.com" }, null)).toBe(false);
  });
  test("Loo Wen Wei by email and the Finance Manager position pass; neither widens to Super Admin (owner 2026-11-26)", () => {
    expect(canSaveSalesReport({ position_name: "Super Admin", email: "wenwei4046@gmail.com" }, null)).toBe(true);
    expect(canSaveSalesReport({ position_name: "Finance Manager", email: "chew.acchouzs@gmail.com" }, null)).toBe(true);
    expect(canSaveSalesReport({ position_name: "Super Admin", email: "nico@houzs.com" }, null)).toBe(false);
    expect(canSaveSalesReport({ position_name: "Finance Executive", email: "fin@houzs.com" }, null)).toBe(false);
  });
  test("a sales attendee of THIS project is accepted via attendeeEmails; non-attendee non-Sales roles still rejected", () => {
    const attendees = new Set(["anthony@houzs.com", "adrian@houzs.com"]);
    expect(canSaveSalesReport({ position_name: "Driver", role_name: "Driver", email: "anthony@houzs.com" }, attendees)).toBe(true);
    expect(canSaveSalesReport({ position_name: "Driver", role_name: "Driver", email: "ADRIAN@houzs.com" }, attendees)).toBe(true);
    expect(canSaveSalesReport({ position_name: "Driver", role_name: "Driver", email: "someoneelse@houzs.com" }, attendees)).toBe(false);
    expect(canSaveSalesReport({ position_name: "Owner", email: "hello@houzscentury.com" }, attendees)).toBe(true);
    const mixedAttendees = new Set(["Mixed@case.com"]);
    expect(canSaveSalesReport({ position_name: "Driver", role_name: "Driver", email: "mixed@case.com" }, mixedAttendees)).toBe(false);
  });
});

describe("isSalesReportNote", () => {
  test("a bill-list message and a summary-total message are reports", () => {
    expect(isSalesReportNote("9/10\n1. HC13161 RM10,500 CH")).toBe(true);
    expect(isSalesReportNote("JB @ Sutera Mall 9-11/10\n9/10:RM10,500\n10/10:RM37,865+2883\nTotal RM48,185+2883")).toBe(true);
    expect(isSalesReportNote("Total RM 1,000")).toBe(true);
  });
  test("plain chat, empty and null are not reports", () => {
    expect(isSalesReportNote("Decoration done, booth ready by 9am")).toBe(false);
    expect(isSalesReportNote("ok noted, thanks")).toBe(false);
    expect(isSalesReportNote("")).toBe(false);
    expect(isSalesReportNote(null)).toBe(false);
  });
});

describe("collectReport", () => {
  const note = (id: number, text: string, author: Partial<Pick<NoteRow, "author_email" | "author_position" | "author_role">> = {}): NoteRow => ({
    id, note: text, created_at: `2026-10-14 0${id}:00:00`, author_email: "ummuaimanlm@gmail.com", author_position: "Operation Executive", author_role: null, ...author,
  });

  test("counts the bills of messages written by someone who may report, newest message winning per booklet number", () => {
    const r = collectReport([
      note(1, "9/10\n1. HC13161 RM10,500 CH"),
      note(2, "10/10\n1. HC13162 RM1999 Ethan\n2. HC13163 RM4172 + 710(T) Ethan"),
      note(3, "1. HC99999 RM100 Me", { author_email: "rep@houzs.com", author_position: "Sales Executive" }),
      note(4, "10/10\n1. HC13162 RM2099 Ethan"),
    ], "2026-10-09", null);
    expect(r.bills.map((b) => [b.ref_token, b.amount_sen, b.report_date, b.source_activity_id, b.extra_sen])).toEqual([
      ["HC13162", 209900, "2026-10-10", 4, null],
      ["HC13163", 417200, "2026-10-10", 2, 71000],
      ["HC13161", 1050000, "2026-10-09", 1, null],
    ]);
    expect([...r.report_activity_ids].sort()).toEqual([1, 2, 4]);
    expect(r.summary).toBeNull();
  });

  test("a message all of whose bills were overtaken no longer counts as contributing", () => {
    const r = collectReport([note(1, "1. HC1001 RM100 A"), note(2, "1. HC1001 RM150 A")], "2026-10-09", null);
    expect(r.bills.map((b) => [b.ref_token, b.amount_sen])).toEqual([["HC1001", 15000]]);
    expect(r.report_activity_ids).toEqual([2]);
  });

  test("the latest summary by someone who may report is the event's summary, with its days for checking", () => {
    const r = collectReport([
      note(1, "Total RM 1,000", { author_email: "hello@houzscentury.com", author_position: "Owner" }),
      note(2, "JB @ Sutera Mall 9-11/10\n9/10:RM10,500\n10/10:RM37,865+2883\nTotal RM48,185+2883"),
      note(3, "Total RM 5", { author_email: "rep@houzs.com", author_position: "Sales Executive" }),
    ], "2026-10-09", null);
    expect(r.summary).toEqual({ activity_id: 2, total_sen: 4818500, days_sen: 4836500, created_at: "2026-10-14 02:00:00" });
    expect(r.bills).toEqual([]);
  });

  test("a paste counts from the event's own people; a Sales Person from another event does not", () => {
    const r = collectReport([
      /* Peter — Sales Director (position) — counts via the open Sales tier (owner 2026-11-09). */
      note(1, "1. HC2001 RM100 CH", { author_email: "yzhe212@gmail.com", author_position: "Sales Director", author_role: "Sales Director" }),
      note(2, "1. HC2002 RM200 Anthony", { author_email: "anthony@houzs.com", author_position: "Sales Executive", author_role: "Sales Person" }),
      /* A Sales Person who is NOT this event's attendee or PIC — no longer counts. */
      note(3, "1. HC2003 RM300 Random", { author_email: "random@houzs.com", author_position: "Sales Executive", author_role: "Sales Person" }),
      note(4, "1. HC2004 RM400 Driver", { author_email: "driver@houzs.com", author_position: "Driver", author_role: "Driver" }),
    ], "2026-10-09", new Set(["anthony@houzs.com"]));
    expect(r.bills.map((b) => b.ref_token).sort()).toEqual(["HC2001", "HC2002"]);
  });
});

describe("eventPeopleEmailsSql", () => {
  test("reads the Sales Attending and the PIC, with the caller's predicate on both halves", () => {
    const sql = eventPeopleEmailsSql("p.company_id = ?");
    expect(sql).toContain("FROM project_sales_attendees psa");
    expect(sql).toContain("JOIN users u ON u.id = p.pic_id");
    expect(sql.split("p.company_id = ?").length - 1).toBe(2);
  });
});

describe("indexOrdersByToken / matchBill", () => {
  test("reads the booklet number out of Ref No. and the migrated ref, and matches the whole token only", () => {
    const index = indexOrdersByToken([
      order({ doc_no: "HC-SO-2609-116", customer_so_no: "HC13263 share with yuny" }),
      order({ doc_no: "HC-SO-013462", ref: "HC13503 + ZNT6191" }),
    ]);
    expect(matchBill("HC13263", 344, index).so_doc_no).toBe("HC-SO-2609-116");
    expect(matchBill("ZNT6191", 344, index).so_doc_no).toBe("HC-SO-013462");
    expect(matchBill("HC1326", 344, index).status).toBe("not_opened");
    expect(matchBill("HC13503", 344, index).so_amount_sen).toBe(650000);
  });

  test("an order under another event is opened but flagged; an unlinked one is flagged as such", () => {
    const index = indexOrdersByToken([
      order({ doc_no: "HC-SO-1", customer_so_no: "HC8993", project_id: 345 }),
      order({ doc_no: "HC-SO-2", customer_so_no: "HC8994", project_id: null }),
    ]);
    const other = matchBill("HC8993", 344, index);
    expect(other.status).toBe("opened");
    expect(other.other_event).toBe(true);
    expect(other.so_project_id).toBe(345);
    const unlinked = matchBill("HC8994", 344, index);
    expect(unlinked.unlinked).toBe(true);
    expect(unlinked.other_event).toBe(false);
  });

  test("when two orders carry the same number, this event's wins, then an unlinked one", () => {
    const index = indexOrdersByToken([
      order({ doc_no: "HC-SO-9", customer_so_no: "HC8993", project_id: 345 }),
      order({ doc_no: "HC-SO-5", customer_so_no: "HC8993", project_id: 344 }),
      order({ doc_no: "HC-SO-7", customer_so_no: "HC8993", project_id: null }),
    ]);
    expect(matchBill("HC8993", 344, index).so_doc_no).toBe("HC-SO-5");
    expect(matchBill("HC8993", 999, index).so_doc_no).toBe("HC-SO-7");
  });

  test("the amount is the order's revenue total, falling back to the migrated local total", () => {
    const index = indexOrdersByToken([order({ doc_no: "HC-SO-3", customer_so_no: "HC1", ref: "HC9001", total_revenue_sen: 0, local_total_sen: 300000 })]);
    expect(matchBill("HC9001", 344, index).so_amount_sen).toBe(300000);
  });
});

describe("resolveAttendee", () => {
  test("exact, then first-name, then a word, then initials; ambiguity resolves to nobody", () => {
    expect(resolveAttendee("Jason Lee", ATTENDEES)?.sales_rep_id).toBe(11);
    expect(resolveAttendee("jason", ATTENDEES)?.sales_rep_id).toBe(11);
    expect(resolveAttendee("Melvin", ATTENDEES)?.sales_rep_id).toBe(12);
    expect(resolveAttendee("Mei Ting", ATTENDEES)?.sales_rep_id).toBe(13);
    expect(resolveAttendee("Wong", ATTENDEES)?.sales_rep_id).toBe(13);
    expect(resolveAttendee("Ting", ATTENDEES)).toBeNull();
    const withChea = [...ATTENDEES, { sales_rep_id: 15, rep_name: "Chea Huan", user_name: null, rep_user_id: 105 }];
    expect(resolveAttendee("CH", withChea)?.sales_rep_id).toBe(15);
    expect(resolveAttendee("ST", withChea)?.sales_rep_id).toBe(14);
    expect(resolveAttendee("MT", withChea)).toBeNull();
    expect(resolveAttendee("Adrian", ATTENDEES)).toBeNull();
    expect(resolveAttendee(null, ATTENDEES)).toBeNull();
    expect(resolveAttendee("  ", ATTENDEES)).toBeNull();
  });
});

describe("matchBills + summarizeBills", () => {
  test("totals per event and per person, with the not-opened sum the chip shows in red", () => {
    const orders = [
      order({ doc_no: "HC-SO-1", customer_so_no: "HC8993" }),
      order({ doc_no: "HC-SO-2", customer_so_no: "HC8995", project_id: 345 }),
    ];
    const bills = [
      bill({ line: 1, ref_token: "HC8993", amount_sen: 650000, salesperson_name: "Jason" }),
      bill({ line: 2, ref_token: "HC8994", amount_sen: 499900, salesperson_name: "Melvin" }),
      bill({ line: 3, ref_token: "HC8995", amount_sen: 200000, salesperson_name: "Jason" }),
      bill({ line: 4, ref_token: "HC8996", amount_sen: 120000, salesperson_name: "Adrian" }),
      bill({ line: 5, ref_token: "HC8997", amount_sen: 50000, salesperson_name: null }),
    ];
    const matched = matchBills(bills, 344, orders, ATTENDEES);
    expect(matched.map((b) => [b.ref_token, b.match.status, b.sales_rep_id])).toEqual([
      ["HC8993", "opened", 11],
      ["HC8994", "not_opened", 12],
      ["HC8995", "opened", 11],
      ["HC8996", "not_opened", null],
      ["HC8997", "not_opened", null],
    ]);

    const { persons, totals } = summarizeBills(matched, ATTENDEES);
    expect(totals).toEqual({
      count: 5, amount_sen: 1519900,
      opened_count: 2, opened_sen: 850000,
      not_opened_count: 3, not_opened_sen: 669900,
      other_event_count: 1,
    });
    expect(persons.map((p) => [p.name, p.sales_rep_id, p.not_opened_sen, p.opened_sen, p.other_event_count])).toEqual([
      ["Melvin Tan", 12, 499900, 0, 0],
      ["Adrian", null, 120000, 0, 0],
      ["(no name)", null, 50000, 0, 0],
      ["Jason Lee", 11, 0, 850000, 1],
    ]);
    expect(persons[3]!.rep_user_id).toBe(101);
  });

  test("an empty report summarises to zeros and no persons", () => {
    const { persons, totals } = summarizeBills([], ATTENDEES);
    expect(persons).toEqual([]);
    expect(totals.count).toBe(0);
    expect(totals.not_opened_sen).toBe(0);
  });
});

describe("a report posted again to fix a typo", () => {
  const note = (id: number, text: string): NoteRow => ({ id, note: text, created_at: `2026-10-14 0${id}:00:00`, author_email: "ummuaimanlm@gmail.com", author_position: "Owner", author_role: null });
  test("replaces the first, so the mistyped bill goes", () => {
    const first = ["13/9", "1. ZNT6730 RM100 A", "2. ZNT6766 RM100 B", "3. ZNF6767 RM100 C"].join("\n");
    const r = collectReport([note(1, first), note(2, first.replace("ZNF6767", "ZNT6767"))], "2026-09-11", null);
    expect(r.bills.map((b) => b.ref_token).sort()).toEqual(["ZNT6730", "ZNT6766", "ZNT6767"]);
  });
  test("a later message of new bills for the day adds to it", () => {
    const first = ["13/9", "1. ZNT6730 RM100 A", "2. ZNT6766 RM100 B"].join("\n");
    const r = collectReport([note(1, first), note(2, ["13/9", "1. ZNT6800 RM100 C"].join("\n"))], "2026-09-11", null);
    expect(r.bills).toHaveLength(3);
  });
});

describe("renameRef", () => {
  test("changes the reference as a whole word", () => {
    expect(renameRef("3. ZNF6767 RM4300 ADRIAN", "ZNF6767", "ZNT6767")).toBe("3. ZNT6767 RM4300 ADRIAN");
  });
  test("a reference the message does not print changes nothing", () => {
    expect(renameRef("3. ZNF67670 RM4300", "ZNF6767", "ZNT6767")).toBeNull();
  });
});
