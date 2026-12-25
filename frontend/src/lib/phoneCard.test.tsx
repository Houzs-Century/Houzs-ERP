import { describe, expect, it } from "vitest";
import { isBlankCell, phoneCardOf } from "./phoneCard";

/* Column keys and headings as ten lists of the app declare them. */
const list = (spec: string) => spec.split("|").map((part) => {
  const [key, label] = part.split("=");
  return { key: key!, label: label ?? "" };
});

const pick = (spec: string) => {
  const card = phoneCardOf(list(spec), null, []);
  const k = (c: { key: string } | undefined) => c?.key ?? null;
  return { title: k(card.title), state: k(card.state), sub: k(card.sub), facts: card.facts.map((c) => c.key), actions: card.actions.map((c) => c.key) };
};

describe("what the phone card picks from a list's own columns", () => {
  it.each([
    ["support requests", "problem=Problem|request=Request|status=Status|urgency=Urgency|submitted=Submitted|by=Handled by|updated=Last update", "problem", "status"],
    ["projects", "name=Project|stage=Stage|progress_pct=Progress|pic_name=PIC|start_date=Start|end_date=End|rental=Rental (RM)", "name", "stage"],
    ["service cases", "_select=|stage=Stage|assr_no=ASSR No|complained_date=Date|customer_name=Customer|sales_agent=Salesperson", "assr_no", "stage"],
    ["team members", "select=|name=Member|status=Status|department=Department|actions=", "name", "status"],
    ["fleet health", "lorry=Lorry|status=Status|mileage=Mileage|nextService=Next service|problem=Open problem", "lorry", "status"],
    ["attendance", "date=Date|day=Day|employee=Employee|shift=Shift|in=Time In|out=Time Out|status=Status", "employee", "status"],
    ["supplier invoices", "kind=Kind|number=No.|supplier=Supplier|date=Date|due=Due|total=Total|outstanding=Outstanding|status=Status", "number", "status"],
    ["commission months", "month=Month|release_amount=Release|booked_amount=Booked|je_no=Entry|month_status=Status", "month", "month_status"],
    ["stock ledger", "when=When|type=Type|warehouse=Warehouse|product=Product|qty=Qty|source=Source Doc", "product", null],
    ["lorry capacity", "plate=Lorry|is_internal=In-house|work_days=Work Days|utilisation=Utilisation|total_trips=Total Trips", "plate", null],
  ])("%s: names the row and its state", (_name, spec, title, state) => {
    const card = pick(spec as string);
    expect(card.title).toBe(title);
    expect(card.state).toBe(state);
    expect(card.facts.length).toBeLessThanOrEqual(5);
    expect(card.facts).not.toContain(title);
  });

  it("keeps every column: what is not on the card is in the rest", () => {
    const columns = list("select=|name=Member|status=Status|a=Alpha|b=Beta|c=Gamma|d=Delta|e=Epsilon|f=Zeta|go=");
    const card = phoneCardOf(columns, null, []);
    const placed = [card.lead, card.title, card.sub, card.state, ...card.facts, ...card.actions, ...card.rest].filter(Boolean);
    expect(new Set(placed).size).toBe(columns.length);
    expect(card.actions.map((c) => c.key)).toEqual(["go"]);
  });

  it("lets a list choose, and can reach a column the table has switched off", () => {
    const shown = list("doc_no=Doc No.|debtor_name=Customer|status=Status");
    const hidden = list("balance=Balance");
    const card = phoneCardOf(shown, { primary: "debtor_name", sub: "doc_no", cells: ["balance"] }, hidden);
    expect([card.title?.key, card.sub?.key, card.state?.key, card.facts[0]?.key]).toEqual(["debtor_name", "doc_no", "status", "balance"]);
  });

  it("knows a cell with nothing to read", () => {
    expect([null, "", "-", " — "].map(isBlankCell)).toEqual([true, true, true, true]);
    expect(isBlankCell(<span><span>-</span></span>)).toBe(true);
    expect(isBlankCell(0)).toBe(false);
    expect(isBlankCell(<input type="checkbox" />)).toBe(false);
  });
});
