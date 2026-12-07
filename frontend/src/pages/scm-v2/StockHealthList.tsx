/* Procurement Overview · every dead or buffer row (owner 2026-10-31: the table
   showed 40 of 717 rows; list them all, sort, export). The page's own payload
   carries only the 50 largest; this reads the full lists of the SAME cached
   report from GET /procurement-overview/stock-health when the table is shown. */
import { variantWords } from "../../vendor/scm/lib/variant-key-label";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { authedFetch } from "../../vendor/scm/lib/authed-fetch";
import { fmtSen } from "../../../../shared/src/vendor/shared/format";
import { SortTh, Td, useTableSort } from "../../components/scm-v2/OverviewKit";

/** `noVariant`: blank variant on a bedframe / sofa / dining item - no order can take it until staff key the variant. */
export type DeadRow = { warehouse: string; category: string; itemCode: string; variantKey: string; name: string | null; qty: number; valueSen: number; idleDays: number | null; batches?: string[]; noVariant?: boolean };
export type BufferRow = { warehouse: string; category: string; itemCode: string; variantKey: string; name: string | null; bufferQty: number; valueSen: number; lastIn: string | null; heldDays: number | null; batches?: string[] };

type Col<R> = { k: string; label: string; left?: boolean; value: (r: R) => number | string | null; show: (r: R) => string; tone?: (r: R) => string };

type SetRow = { warehouse: string; category: string; itemCode: string; variantKey: string; valueSen: number; batches?: string[] };
export type SofaSet = { sortKey: string; label: string };

/** Owner 2026-12-01: a sofa set is its batch no (the PO it came in on) plus its model, so
 *  pieces sharing a batch and a model in one warehouse are one set (5539 2A + L and 5535 2S
 *  on one PO are two sets). A row with no batch (older stock) falls back to the
 *  model (code before the first "-", as procurement-overview.ts groups it) + variant. */
export function sofaSets(rows: readonly SetRow[]): Map<SetRow, SofaSet> {
  const groups = new Map<string, SetRow[]>();
  for (const r of rows) {
    if (r.category !== "SOFA") continue;
    const batches = r.batches ?? [];
    const model = r.itemCode.split("-")[0] || r.itemCode;
    const key = batches.length ? `B|${batches.join(", ")} · ${model}|${r.warehouse}` : `M|${model} · ${variantWords(r.variantKey)}|${r.warehouse}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out = new Map<SetRow, SofaSet>();
  for (const [key, members] of groups) {
    const name = key.split("|")[1]!;
    const total = members.reduce((a, r) => a + r.valueSen, 0);
    const label = `${name} · ${members.length} ${members.length === 1 ? "pc" : "pcs"} · ${fmtSen(total)}`;
    for (const r of members) out.set(r, { sortKey: key, label });
  }
  return out;
}

/** PURE. "XAMMAR-2A(RHF)" + "XAMMAR-L(LHF)" -> "XAMMAR-2A(RHF)+L(LHF)"; codes of different models stay whole. */
export function setCodes(codes: readonly string[]): string {
  const model = (c: string) => (c.includes("-") ? c.slice(0, c.indexOf("-") + 1) : null);
  const m = model(codes[0] ?? "");
  if (m && codes.every((c) => model(c) === m)) return m + codes.map((c) => c.slice(m.length)).join("+");
  return codes.join("+");
}

type MergeRow = SetRow & { name: string | null; qty?: number; bufferQty?: number; idleDays?: number | null; heldDays?: number | null; lastIn?: string | null };
const maxOf = (xs: Array<number | null | undefined>): number | null => {
  const ns = xs.filter((x): x is number => typeof x === "number");
  return ns.length ? Math.max(...ns) : null;
};

/** Owner 2026-12-01: the pieces of one sofa set print as ONE row ("XAMMAR-2A(RHF) + XAMMAR-L(LHF)"):
 *  qty is the number of complete sets (the smallest piece qty), value the sum, days the longest. */
export function mergeSofaSets<R extends MergeRow>(rows: readonly R[], sets: Map<SetRow, SofaSet>): { rows: R[]; sets: Map<SetRow, SofaSet> } {
  const groups = new Map<string, R[]>();
  const out: R[] = [];
  const outSets = new Map<SetRow, SofaSet>();
  for (const r of rows) {
    const s = sets.get(r);
    if (!s) { out.push(r); continue; }
    if (!groups.has(s.sortKey)) { groups.set(s.sortKey, []); out.push(r); }
    groups.get(s.sortKey)!.push(r);
  }
  return {
    sets: outSets,
    rows: out.map((r) => {
      const s = sets.get(r);
      if (!s) return r;
      const members = groups.get(s.sortKey)!;
      const merged = members.length === 1 ? r : {
        ...r,
        itemCode: setCodes(members.map((m) => m.itemCode)),
        name: members.map((m) => m.name ?? m.itemCode).join(" + "),
        valueSen: members.reduce((a, m) => a + m.valueSen, 0),
        ...(r.qty !== undefined ? { qty: Math.min(...members.map((m) => m.qty ?? 0)) } : {}),
        ...(r.bufferQty !== undefined ? { bufferQty: Math.min(...members.map((m) => m.bufferQty ?? 0)) } : {}),
        ...(r.idleDays !== undefined ? { idleDays: maxOf(members.map((m) => m.idleDays)) } : {}),
        ...(r.heldDays !== undefined ? { heldDays: maxOf(members.map((m) => m.heldDays)) } : {}),
        ...(r.lastIn !== undefined ? { lastIn: members.map((m) => m.lastIn ?? "").sort().at(-1) || null } : {}),
      };
      outSets.set(merged, s);
      return merged;
    }),
  };
}

const setCol = <R extends SetRow>(sets: Map<SetRow, SofaSet>): Col<R> => ({
  k: "set", label: "Sofa set", left: true, value: (r) => sets.get(r)?.sortKey ?? null, show: (r) => sets.get(r)?.label ?? "—",
});

const NO_VARIANT = "No variant";

const DEAD_COLS = (cat: (k: string) => string, sets: Map<SetRow, SofaSet>): Col<DeadRow>[] => [
  { k: "item", label: "Item / variant", left: true, value: (r) => r.itemCode, show: (r) => r.itemCode },
  { k: "variant", label: "Variant", left: true, value: (r) => (r.noVariant ? NO_VARIANT : variantWords(r.variantKey)), show: (r) => (r.noVariant ? NO_VARIANT : variantWords(r.variantKey)) },
  { k: "warehouse", label: "Warehouse", left: true, value: (r) => r.warehouse, show: (r) => r.warehouse },
  { k: "category", label: "Category", left: true, value: (r) => cat(r.category), show: (r) => cat(r.category) },
  setCol(sets),
  { k: "qty", label: "Dead qty", value: (r) => r.qty, show: (r) => String(r.qty) },
  { k: "value", label: "Value", value: (r) => r.valueSen, show: (r) => fmtSen(r.valueSen) },
  { k: "idle", label: "Days since it last went out", value: (r) => r.idleDays, show: (r) => (r.idleDays == null ? "—" : String(r.idleDays)), tone: (r) => ((r.idleDays ?? 0) > 365 ? "text-err" : "") },
];
const BUFFER_COLS = (cat: (k: string) => string, sets: Map<SetRow, SofaSet>): Col<BufferRow>[] => [
  { k: "item", label: "Item / variant", left: true, value: (r) => r.itemCode, show: (r) => r.itemCode },
  { k: "variant", label: "Variant", left: true, value: (r) => variantWords(r.variantKey), show: (r) => variantWords(r.variantKey) },
  { k: "warehouse", label: "Warehouse", left: true, value: (r) => r.warehouse, show: (r) => r.warehouse },
  { k: "category", label: "Category", left: true, value: (r) => cat(r.category), show: (r) => cat(r.category) },
  setCol(sets),
  { k: "qty", label: "Buffer qty", value: (r) => r.bufferQty, show: (r) => String(r.bufferQty) },
  { k: "value", label: "Value", value: (r) => r.valueSen, show: (r) => fmtSen(r.valueSen) },
  { k: "lastIn", label: "Last received", value: (r) => r.lastIn, show: (r) => r.lastIn ?? "—" },
  { k: "held", label: "Held (days)", value: (r) => r.heldDays, show: (r) => (r.heldDays == null ? "—" : String(r.heldDays)), tone: (r) => ((r.heldDays ?? 0) > 90 ? "text-err" : "") },
];

/** The rows as an .xlsx sheet, the columns as shown, money in ringgit. */
export function stockHealthSheet<R>(rows: readonly R[], cols: readonly Col<R>[]): Array<Record<string, string | number | null>> {
  return rows.map((r) => Object.fromEntries(cols.map((c) => [c.label, c.k === "value" ? Number(c.value(r)) / 100 : c.value(r)])));
}

/** `category` / `warehouse`: the row clicked in the tables above, or null for all. */
export function StockHealthList({ kind, query, catLabel, category, warehouse }: { kind: "dead" | "buffer"; query: string; catLabel: (k: string) => string; category: string | null; warehouse: string | null }) {
  const q = useQuery({
    queryKey: ["procurement-overview", "stock-health", query],
    queryFn: () => authedFetch<{ dead: DeadRow[]; buffer: BufferRow[] }>(`/procurement-overview/stock-health?${query}`),
    staleTime: 60_000,
  });
  const [search, setSearch] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const merged = useMemo(() => {
    const raw = ((kind === "dead" ? q.data?.dead : q.data?.buffer) ?? []) as Array<DeadRow | BufferRow>;
    return mergeSofaSets(raw, sofaSets(raw));
  }, [q.data, kind]);
  const full = merged.rows;
  const sets = merged.sets;
  const cols = useMemo(() => ((kind === "dead" ? DEAD_COLS(catLabel, sets) : BUFFER_COLS(catLabel, sets)) as Col<DeadRow | BufferRow>[])
    .filter((c) => c.k !== "set" || sets.size > 0), [kind, catLabel, sets]);
  const all = useMemo(() => full
    .filter((r) => (!category || r.category === category) && (!warehouse || r.warehouse === warehouse)), [full, category, warehouse]);
  const needle = search.trim().toLowerCase();
  const rows = useMemo(() => (needle ? all.filter((r) => `${r.itemCode} ${r.variantKey} ${variantWords(r.variantKey)} ${r.name ?? ""} ${r.warehouse} ${catLabel(r.category)}`.toLowerCase().includes(needle)) : all), [all, needle, catLabel]);
  const byKey = useMemo(() => new Map(cols.map((c) => [c.k, c])), [cols]);
  const { sorted, sort, toggle } = useTableSort(rows, (r, k) => byKey.get(k)?.value(r) ?? null);
  const total = rows.reduce((a, r) => a + r.valueSen, 0);

  const exportXlsx = async () => {
    setErr(null);
    try {
      const XLSX = await import("../../lib/xlsx-runtime");
      const ws = XLSX.utils.json_to_sheet(stockHealthSheet(sorted, cols));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, kind === "dead" ? "Dead items" : "Buffer items");
      XLSX.writeFileXLSX(wb, `${kind === "dead" ? "dead" : "buffer"}-items${category ? `-${category}` : ""}${warehouse ? `-${warehouse}` : ""}.xlsx`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not build the Excel file.");
    }
  };

  return (
    <div className="mt-1">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search item, warehouse, category" aria-label="Search these rows"
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-[12px]" />
        <span className="text-[11.5px] text-ink-muted tabular-nums">{q.isLoading ? "Loading…" : `${rows.length} rows · ${fmtSen(total)}`}</span>
        <button type="button" onClick={() => void exportXlsx()} disabled={!rows.length}
          className="h-8 rounded-md border border-border bg-surface px-3 text-[12px] font-semibold text-ink hover:border-primary/40 disabled:opacity-50">Export Excel</button>
      </div>
      {(q.error || err) && <div className="mb-2 rounded-md border border-err/40 bg-err/5 p-2 text-[12px] text-err">{err ?? (q.error instanceof Error ? q.error.message : "Could not load the list.")}</div>}
      <div className="max-h-[480px] overflow-auto">
        <table className="w-full border-collapse">
          <thead className="sticky top-0 bg-surface"><tr>{cols.filter((c) => c.k !== "variant").map((c) => <SortTh key={c.k} left={c.left} k={c.k} sort={sort} onSort={toggle}>{c.label}</SortTh>)}</tr></thead>
          <tbody>{sorted.map((r, i) => (
            <tr key={`${r.itemCode}|${r.variantKey}|${r.warehouse}|${i}`}>
              {cols.filter((c) => c.k !== "variant").map((c) => c.k === "item"
                ? <Td key={c.k} left><span title={r.name ?? ""}>{r.itemCode}</span>{r.variantKey && <span className="block max-w-[320px] truncate text-[10.5px] text-ink-muted">{variantWords(r.variantKey)}</span>}
                  {"noVariant" in r && r.noVariant && <span title="No variant keyed on this stock, so no order can take it. Key the variant." className="mt-0.5 inline-block rounded border border-amber-500/40 bg-warning-bg px-1 text-[10px] font-semibold text-warning-text">{NO_VARIANT}</span>}</Td>
                : <Td key={c.k} left={c.left} className={c.tone?.(r) ?? ""}>{c.show(r)}</Td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}
