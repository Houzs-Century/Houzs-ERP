import { useState } from "react";
import type { MobileDestination } from "./mobileRoute";
import { findInMenu } from "./staffPages";

export function MobileMenuSheet({ groups, onOpen, onClose }: {
  groups: readonly { group: string; items: MobileDestination[] }[];
  onOpen: (to: string, label: string, fullPage?: true) => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const shown = findInMenu(groups, typed);
  return (
    <div className="sheet-bd" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" style={{ height: "88%" }}>
        <div className="grab" />
        <div className="sheet-head">
          <div>
            <div className="ey" style={{ color: "var(--hz-c-accent)" }}>Menu</div>
            <div style={{ fontSize: 16, fontWeight: 800, color: "var(--hz-c-ink)", marginTop: 2 }}>Where to next?</div>
          </div>
          <button className="sheet-x" onClick={onClose} aria-label="Close menu">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
        {groups.length > 0 && (
          <div style={{ padding: "0 16px 10px" }}>
            <input
              type="search"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="Find a page"
              aria-label="Find a page"
              style={{ width: "100%", height: 42, borderRadius: 10, border: "1px solid var(--line)", background: "var(--hz-c-surface)", padding: "0 12px", fontFamily: "inherit", color: "var(--hz-c-ink)" }}
            />
          </div>
        )}
        <div className="sheet-scroll">
          {shown.map(({ group, items }) => (
            <div className="mgroup" key={group}>
              <div className="mgh"><span className="gl">{group}</span></div>
              <div className="mgrid">
                {items.map((it) => (
                  <button className="mcard" key={it.to} onClick={() => onOpen(it.to, it.label, it.fullPage)}>
                    <span className="ml">{it.label}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          {shown.length === 0 && (
            <div style={{ textAlign: "center", color: "var(--hz-c-ink-soft)", fontSize: 12, padding: "24px 0" }}>
              {groups.length === 0 ? "No modules available for your position." : `No page called "${typed.trim()}". Try another word.`}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
