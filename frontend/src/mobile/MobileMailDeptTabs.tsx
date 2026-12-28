import { ALL_TAB, OVERVIEW_TAB, showsAllTab, waitingAge, type DeptTab } from "../pages/MailCenter/mail-dept-tabs";

/** Mobile: the department tabs as one horizontally scrolling chip row. */
export function MobileDeptChips({
  tabs,
  current,
  companyScope,
  onSelect,
}: {
  tabs: readonly DeptTab[];
  current: string;
  companyScope: boolean;
  onSelect: (id: string) => void;
}) {
  if (tabs.length === 0) return null;
  const chip = (id: string, label: string, unread: number) => (
    <button key={id} role="tab" aria-selected={current === id} className={"chip" + (current === id ? " on" : "")} onClick={() => onSelect(id)}>
      {label}
      {unread > 0 ? ` · ${unread}` : ""}
    </button>
  );
  return (
    <div role="tablist" aria-label="Departments" className="chips" style={{ display: "flex", gap: 7, overflowX: "auto", marginBottom: 7 }}>
      {companyScope && chip(OVERVIEW_TAB, "Overview", 0)}
      {showsAllTab(tabs) && chip(ALL_TAB, "All", tabs.reduce((n, t) => n + t.unread, 0))}
      {tabs.map((t) => chip(t.id, t.name, t.unread))}
    </div>
  );
}

/** Mobile: the Management overview, one card per department; a card opens that department. */
export function MobileDeptOverview({
  tabs,
  now,
  error,
  onOpen,
}: {
  tabs: readonly DeptTab[];
  now: number;
  error: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
      {error && <div style={{ fontSize: 12, color: "var(--err, var(--hz-dk-err, #b42318))" }}>Couldn&apos;t load the department figures. {error}</div>}
      {tabs.map((t) => {
        const age = waitingAge(t.oldestUnansweredAt, now);
        return (
          <button
            key={t.id}
            type="button"
            onClick={() => onOpen(t.id)}
            style={{ textAlign: "left", background: "var(--hz-dk-surface, #fff)", border: "1px solid var(--line)", borderRadius: 12, padding: "11px 13px", fontFamily: "inherit", cursor: "pointer" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 7 }}>
              <span style={{ fontWeight: 700, fontSize: 13.5, color: "var(--ink, #111)" }}>{t.name}</span>
              <span style={{ fontSize: 11, color: "var(--mut)" }}>
                {t.mailboxes.length} {t.mailboxes.length === 1 ? "mailbox" : "mailboxes"}
              </span>
            </div>
            <div style={{ display: "flex", gap: 14, fontSize: 12, color: "var(--mut)" }}>
              <span><b style={{ color: t.unread > 0 ? "var(--brand-d)" : "inherit" }}>{t.unread}</b> unread</span>
              <span><b>{t.open}</b> open</span>
              <span>Oldest waiting: <b>{age || "None"}</b></span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
