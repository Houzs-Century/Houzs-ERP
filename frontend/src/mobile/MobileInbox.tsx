import { useState } from "react";
import { hrRequestNotice, type HrRequestNotice, type SystemNoticeLink } from "../components/systemNoticeLink";
import type { NoticeApproval } from "../components/useAnnouncementBanner";
import { TODO_ROWS, UPDATE_ROWS, type NoticeRow } from "../components/notificationGroups";
import { useNotificationGroups } from "../hooks/useNotificationGroups";
import { cn } from "../lib/utils";
import { localizeAnnouncement, useMobileLang } from "./mobileI18n";
import "./mobile.css";

type Props = {
  onBack: () => void;
  onOpenProject: (id: number) => void;
  onOpenAnnouncement: (id: string) => void;
  onOpenHrRequest: (notice: HrRequestNotice) => void;
  onOpenApproval: (approval: NoticeApproval | null, link: SystemNoticeLink) => void;
};

const TITLE = "block text-[14px] font-[650] leading-[1.4] text-ink";
const LINK = "border-0 bg-transparent text-[13px] font-[650] text-primary disabled:text-ink-muted";
const SECTION = "flex min-h-[44px] items-center gap-2 border-b border-border-subtle bg-surface-2 px-[15px] text-[13px] font-bold text-ink";
const PLAIN_BUTTON = "block w-full border-0 bg-transparent p-0 text-left";

function askedOf(row: NoticeRow): string {
  if (row.notice?.approval?.state !== "waiting") return row.title;
  const need = /needs Purchaser OK$/.test(row.fullTitle) ? "needs Purchaser OK" : /needs confirmation$|to confirm: /.test(row.fullTitle) ? "needs confirmation" : /needs (?:level-\d )?approval$|to approve: |^Approval needed: /.test(row.fullTitle) ? "needs approval" : null;
  return need ? `${row.title} ${need}` : row.title;
}

function RowText({ row, title }: { row: NoticeRow; title: string }) {
  return (
    <span className="flex min-w-0 flex-col gap-[3px]">
      <span className="flex flex-wrap items-center gap-1.5">
        <span
          className={cn(
            "whitespace-nowrap rounded-full px-[7px] py-px text-[9.5px] font-bold uppercase tracking-[.05em]",
            row.labelCls ?? "border border-border bg-surface-dim text-ink-secondary",
          )}
        >
          {row.label}
        </span>
        <span className={cn("ml-auto shrink-0 text-[11px]", row.late ? "font-[650] text-err" : "text-ink-muted")}>{row.when}</span>
      </span>
      <span className={TITLE}>{title}</span>
      {row.detail && <span className="block whitespace-pre-wrap break-words text-[12.5px] leading-[1.45] text-ink-secondary">{row.detail}</span>}
      {row.status && <span className="text-[12.5px] font-[650] text-ink-secondary">{row.status}</span>}
    </span>
  );
}

function ShowAll({ total, limit, open, onToggle }: { total: number; limit: number; open: boolean; onToggle: () => void }) {
  if (total <= limit) return null;
  return (
    <button type="button" onClick={onToggle} aria-expanded={open} className="min-h-[46px] w-full border-0 border-b border-solid border-border-subtle bg-surface text-[13px] font-[650] text-primary">
      {open ? "Show fewer" : `Show all ${total}`}
    </button>
  );
}

function Nothing({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="border-b border-border-subtle bg-surface px-[15px] py-6 text-center text-[12.5px] text-ink-secondary">
      <b className="mb-0.5 block text-[13.5px] text-ink">{title}</b>
      {hint}
    </div>
  );
}

/** The phone's one page for every notice, in the same two groups as the bell on the computer. */
export function MobileInbox({ onBack, onOpenProject, onOpenAnnouncement, onOpenHrRequest, onOpenApproval }: Props) {
  const groups = useNotificationGroups();
  const lang = useMobileLang();
  const [allTodo, setAllTodo] = useState(false);
  const [allUpdates, setAllUpdates] = useState(false);
  const { todo, updates, otherProjects, newUpdates, loading, loadFailed, actionError } = groups;
  const known = !loading && !loadFailed;

  const inReaderLanguage = (row: NoticeRow): NoticeRow => {
    if (!row.notice) return row;
    const text = localizeAnnouncement(row.notice, lang);
    if (!text.isTranslated) return row;
    return { ...row, title: text.title, detail: row.kind === "system" && row.detail ? text.body : row.detail };
  };

  const openerOf = (row: NoticeRow): (() => void) | null => {
    const { projectId, notice } = row;
    if (projectId != null) return () => onOpenProject(projectId);
    if (!notice) return null;
    if (row.kind === "announcement") return () => onOpenAnnouncement(notice.id);
    const hr = hrRequestNotice(notice.source);
    if (hr) return () => { groups.markRead(row); onOpenHrRequest(hr); };
    const { approval } = notice;
    const { link } = row;
    if (!link || (!approval && !/^\/(projects|mail-center)\//.test(link.to))) return null;
    return () => {
      if (!row.openKeeps) groups.markRead(row);
      onOpenApproval(approval ?? null, link);
    };
  };

  const todoRow = (raw: NoticeRow) => {
    const row = inReaderLanguage(raw);
    const open = openerOf(row);
    const human = row.kind === "announcement";
    const action = human ? "Acknowledge" : open ? "Open" : "Mark read";
    const title = askedOf(row);
    const button = cn("min-h-[44px] rounded-lg border border-solid border-primary px-3 text-[13px] font-bold", row.late ? "bg-primary text-white dark:text-bg" : "bg-surface text-primary");
    return (
      <div key={row.key} className="grid grid-cols-[auto_1fr_auto] items-start gap-2.5 border-b border-border-subtle bg-surface px-[15px] py-3">
        <span className="mt-1.5 h-[7px] w-[7px] rounded-full bg-err" />
        <div className="min-w-0">
          {open ? <button type="button" onClick={open} className={PLAIN_BUTTON}><RowText row={row} title={title} /></button> : <RowText row={row} title={title} />}
          {action !== "Open" && (
            <button type="button" onClick={() => groups.markRead(row)} aria-label={`${action}: ${row.fullTitle}`} className={cn("mt-2", button)}>
              {action}
            </button>
          )}
          {row.openKeeps && open && (
            <button type="button" onClick={() => groups.markRead(row)} aria-label={`Mark read: ${row.fullTitle}`} className={cn(LINK, "mt-1 min-h-[44px]")}>Mark read</button>
          )}
        </div>
        {action === "Open" && open && (
          <button type="button" onClick={open} aria-label={`Open: ${row.fullTitle}`} className={cn("self-center", button)}>
            Open
          </button>
        )}
      </div>
    );
  };

  const updateRow = (raw: NoticeRow) => {
    const row = inReaderLanguage(raw);
    const open = openerOf(row);
    const tap = open || row.unread ? () => { groups.markRead(row); open?.(); } : null;
    const cls = cn("grid w-full grid-cols-[auto_1fr] gap-2.5 border-0 border-b border-solid border-border-subtle px-[15px] py-3 text-left", row.unread ? "bg-primary-soft" : "bg-surface");
    const content = (
      <>
        <span className={cn("mt-1.5 h-[7px] w-[7px] rounded-full", row.unread ? "bg-primary" : "bg-border")} />
        <RowText row={row} title={row.title} />
      </>
    );
    return tap
      ? <button key={row.key} type="button" onClick={tap} className={cls}>{content}</button>
      : <div key={row.key} className={cls}>{content}</div>;
  };

  const waiting = <div className="border-b border-border-subtle bg-surface py-6 text-center text-[12.5px] text-ink-muted">Loading…</div>;

  return (
    <div className="hz-m" style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr">
        <button type="button" onClick={onBack} className="back" style={{ marginBottom: 7 }}>
          <span className="chev">{"‹"}</span> Back
        </button>
        <div className="scr-title">Notifications</div>
      </header>

      <div className="scroll hz-scroll" style={{ paddingBottom: 120 }}>
        {loadFailed && (
          <div role="alert" className="flex items-center gap-2.5 bg-err-bg px-[15px] text-[12.5px] text-ink">
            <span className="py-3">Some notifications could not be loaded.</span>
            <button type="button" onClick={groups.reload} className={cn(LINK, "ml-auto min-h-[44px] whitespace-nowrap")}>Try again</button>
          </div>
        )}
        {actionError && <div role="alert" className="bg-err-bg px-[15px] py-3 text-[12.5px] text-ink">{actionError}</div>}

        <section aria-label="To do">
          <div className={SECTION}>
            To do
            {todo.length > 0 && <span className="rounded-full px-[7px] py-px text-[10.5px] text-white" style={{ background: "#b23a3a" }}>{todo.length}</span>}
          </div>
          {(allTodo ? todo : todo.slice(0, TODO_ROWS)).map(todoRow)}
          {todo.length === 0 && loading && waiting}
          {todo.length === 0 && known && <Nothing title="Nothing to do" hint="Approvals and notices to confirm show here." />}
          <ShowAll total={todo.length} limit={TODO_ROWS} open={allTodo} onToggle={() => setAllTodo((v) => !v)} />
        </section>

        <section aria-label="Updates">
          <div className={SECTION}>
            Updates
            {newUpdates > 0 && <span className="font-semibold text-ink-muted">{newUpdates} new</span>}
            {newUpdates > 0 && (
              <button type="button" onClick={groups.markUpdatesRead} disabled={groups.markingUpdates} className={cn(LINK, "ml-auto min-h-[44px]")}>
                {groups.markingUpdates ? "Marking…" : "Mark updates read"}
              </button>
            )}
          </div>
          {(allUpdates ? updates : updates.slice(0, UPDATE_ROWS)).map(updateRow)}
          {otherProjects > 0 && (allUpdates || updates.length <= UPDATE_ROWS) && (
            <div className="border-b border-border-subtle bg-surface py-3 text-center text-[12.5px] text-ink-secondary">
              {otherProjects} more {otherProjects === 1 ? "project has" : "projects have"} new updates
            </div>
          )}
          {updates.length === 0 && loading && waiting}
          {updates.length === 0 && otherProjects === 0 && known && <Nothing title="No updates yet" hint="News about your projects and cases shows here." />}
          <ShowAll total={updates.length} limit={UPDATE_ROWS} open={allUpdates} onToggle={() => setAllUpdates((v) => !v)} />
        </section>
      </div>
    </div>
  );
}
