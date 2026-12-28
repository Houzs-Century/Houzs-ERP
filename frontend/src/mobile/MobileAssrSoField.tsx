import { useState } from "react";
import { useBlurDismiss } from "../hooks/useBlurDismiss";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { formatPhone } from "../../../shared/src/vendor/shared/phone";
import { type Any, cellEllipsis, get } from "./assr-case-fields";
import "./mobile.css";

const INK = "var(--hz-dk-ink, #11140f)";
const MUTED = "var(--hz-dk-ink-muted, #767b6e)";
const GREY = "var(--hz-dk-ink-soft, #9aa093)";
const DIM = "var(--hz-dk-border, #e3e6e0)";

export type SoHit = Any;

export function useSoSearch(q: string): { results: SoHit[]; loading: boolean; error: string | null } {
  const needle = q.trim();
  const { data, isFetching, error } = useQuery({
    queryKey: ["mobile-assr-so-search", needle],
    enabled: needle.length >= 2,
    staleTime: 30_000,
    queryFn: ({ signal }) =>
      api.get<{ results?: SoHit[] }>(`/api/assr/search-so?q=${encodeURIComponent(needle)}`, { signal }),
  });
  return {
    results: data?.results ?? [],
    loading: isFetching,
    error: error ? ((error as Error).message || "Could not search sales orders — try again.") : null,
  };
}

export function SoSearchField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const afterBlur = useBlurDismiss();
  const [focused, setFocused] = useState(false);
  const { results, loading } = useSoSearch(focused ? value : "");
  const open = focused && value.trim().length >= 2 && (loading || results.length > 0);
  return (
    <div style={{ position: "relative" }}>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => afterBlur(() => setFocused(false))}
        placeholder="SO #, reference, or customer name…"
        className="fld-i money"
        style={{ width: "100%", boxSizing: "border-box" }}
      />
      {open && (
        <div className="hz-scroll" style={{ position: "absolute", left: 0, right: 0, top: "100%", marginTop: 4, zIndex: 30, border: `1px solid ${DIM}`, borderRadius: 10, background: "var(--hz-c-surface)", maxHeight: 190, overflowY: "auto", boxShadow: "0 10px 24px -10px rgba(17,24,16,.35)" }}>
          {loading && <div style={{ fontSize: 11, color: GREY, padding: "9px 11px" }}>Searching…</div>}
          {!loading && !results.length && <div style={{ fontSize: 11, color: GREY, padding: "9px 11px" }}>No matching sales orders.</div>}
          {results.map((hit, i) => (
            <button
              key={String(get(hit, "docNo", "doc_no")) + i}
              onMouseDown={(e) => { e.preventDefault(); onChange(String(get(hit, "docNo", "doc_no") ?? "")); setFocused(false); }}
              style={{ display: "block", width: "100%", textAlign: "left", border: "none", borderTop: i ? "1px solid var(--hz-dk-border-subtle, #eceee9)" : "none", background: "var(--hz-c-surface)", padding: "9px 11px", cursor: "pointer" }}
            >
              <div className="money" style={{ fontSize: 12, fontWeight: 700, color: INK }}>{String(get(hit, "docNo", "doc_no"))}</div>
              <div style={{ fontSize: 11, color: MUTED, ...cellEllipsis }}>{String(get(hit, "debtorName", "debtor_name") ?? "—")}{get(hit, "phone") ? ` · ${formatPhone(get(hit, "phone"))}` : ""}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
