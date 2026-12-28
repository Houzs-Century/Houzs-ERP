import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { getActiveCompanyId } from "../lib/activeCompany";
import { cn } from "../lib/utils";
import type { NotificationGroupsState } from "../hooks/useNotificationGroups";
import { TODO_ROWS, UPDATE_ROWS, type NoticeRow } from "./notificationGroups";
import { inItsCompany, opensElsewhere } from "./systemNoticeLink";

type Target = { href: string; newWindow: boolean };

function targetOf(row: NoticeRow): Target | null {
  if (row.projectId != null) return { href: `/projects/${row.projectId}`, newWindow: false };
  if (row.kind === "announcement" && row.notice) return { href: `/announcements?id=${encodeURIComponent(row.notice.id)}`, newWindow: false };
  if (!row.link) return null;
  return opensElsewhere(row.link, getActiveCompanyId())
    ? { href: inItsCompany(row.link), newWindow: true }
    : { href: row.link.to, newWindow: false };
}

function OpenLink({ target, onClick, className, children }: { target: Target; onClick: () => void; className: string; children: ReactNode }) {
  return target.newWindow ? (
    <a href={target.href} target="_blank" rel="noopener noreferrer" onClick={onClick} className={className} title="Opens in a new window, in the company it belongs to">
      {children}
    </a>
  ) : (
    <Link to={target.href} onClick={onClick} className={className}>{children}</Link>
  );
}

function RowText({ row, title, preview }: { row: NoticeRow; title: ReactNode; preview: boolean }) {
  return (
    <span className="flex min-w-0 flex-col gap-[3px]">
      <span className="flex items-center gap-1.5">
        <span
          className={cn(
            "rounded-full px-[7px] py-px text-[9.5px] font-bold uppercase tracking-[.05em]",
            row.labelCls ?? "border border-border bg-surface-dim text-ink-secondary",
          )}
        >
          {row.label}
        </span>
        <span
          className={cn("ml-auto shrink-0 text-[10.5px]", row.late ? "font-[650] text-err" : "text-ink-muted")}
          title={row.at ?? undefined}
        >
          {row.when}
        </span>
      </span>
      {title}
      {row.detail && (
        <span className={cn("whitespace-pre-wrap text-[11.5px] leading-[1.45] text-ink-secondary", preview && "line-clamp-2")}>
          {row.detail}
        </span>
      )}
      {row.status && <span className="text-[11.5px] font-[650] text-ink-secondary">{row.status}</span>}
    </span>
  );
}

const TITLE = "text-[12.5px] font-[650] leading-[1.4] text-ink";
const DOT = "mt-1.5 h-[7px] w-[7px] rounded-full";
const LINK = "text-[11.5px] font-[650] text-primary hover:underline disabled:text-ink-muted disabled:no-underline";

function TodoRow({ row, preview, onRead, onNavigate }: { row: NoticeRow; preview: boolean; onRead: () => void; onNavigate: () => void }) {
  const target = targetOf(row);
  const human = row.kind === "announcement";
  const open = () => {
    if (!human && !row.openKeeps) onRead();
    onNavigate();
  };
  const button = cn(
    "self-center whitespace-nowrap rounded-md border border-primary px-2.5 py-[5px] text-[11px] font-bold",
    row.late ? "bg-primary text-white hover:bg-primary/90" : "bg-surface text-primary hover:bg-primary-soft",
  );
  return (
    <div className="grid shrink-0 grid-cols-[auto_1fr_auto] gap-2.5 border-b border-border-subtle bg-surface px-[15px] py-[11px]">
      <span className={cn(DOT, "bg-err")} />
      <RowText
        row={row}
        preview={preview}
        title={target
          ? <OpenLink target={target} onClick={open} className={cn(TITLE, "hover:text-primary")}>{row.title}</OpenLink>
          : <span className={TITLE}>{row.title}</span>}
      />
      {target && !human
        ? (
          <span className="flex flex-col items-end justify-center gap-1.5">
            <OpenLink target={target} onClick={open} className={button}>Open</OpenLink>
            {row.openKeeps && <button type="button" onClick={onRead} aria-label={`Mark read: ${row.fullTitle}`} className={LINK}>Mark read</button>}
          </span>
        )
        : <button type="button" onClick={onRead} aria-label={`${human ? "Acknowledge" : "Mark read"}: ${row.fullTitle}`} className={button}>{human ? "Acknowledge" : "Mark read"}</button>}
    </div>
  );
}

function UpdateRow({ row, preview, onRead, onNavigate }: { row: NoticeRow; preview: boolean; onRead: () => void; onNavigate: () => void }) {
  const target = targetOf(row);
  const cls = cn(
    "grid w-full shrink-0 grid-cols-[auto_1fr] gap-2.5 border-b border-border-subtle px-[15px] py-[11px] text-left",
    row.unread ? "bg-primary-soft" : "bg-surface",
  );
  const content = (
    <>
      <span className={cn(DOT, row.unread ? "bg-primary" : "bg-border")} />
      <RowText row={row} preview={preview} title={<span className={TITLE}>{row.title}</span>} />
    </>
  );
  if (target) {
    return <OpenLink target={target} onClick={() => { onRead(); onNavigate(); }} className={cn(cls, "hover:bg-surface-dim")}>{content}</OpenLink>;
  }
  if (!row.unread) return <div className={cls}>{content}</div>;
  return <button type="button" onClick={onRead} title="Mark read" className={cn(cls, "hover:bg-surface-dim")}>{content}</button>;
}

function ShowAll({ total, limit, open, onToggle }: { total: number; limit: number; open: boolean; onToggle: () => void }) {
  if (total <= limit) return null;
  return (
    <button type="button" onClick={onToggle} aria-expanded={open} className="shrink-0 border-b border-border-subtle bg-surface p-2.5 text-[12px] font-[650] text-primary hover:bg-surface-dim">
      {open ? "Show fewer" : `Show all ${total}`}
    </button>
  );
}

const SECTION = "flex shrink-0 items-center gap-[7px] border-b border-border-subtle bg-surface-2 px-[15px] py-2 text-[12px] font-bold text-ink";

function Nothing({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="shrink-0 border-b border-border-subtle px-[15px] py-5 text-center text-[12px] text-ink-secondary">
      <b className="mb-0.5 block text-[12.5px] text-ink">{title}</b>
      {hint}
    </div>
  );
}

/** The two groups on the computer: the bell shows the first few of each (`preview`), the Notifications page shows all. */
export function NoticeGroupsView({ groups, preview, onNavigate }: { groups: NotificationGroupsState; preview: boolean; onNavigate: () => void }) {
  const [allTodo, setAllTodo] = useState(!preview);
  const [allUpdates, setAllUpdates] = useState(!preview);
  const { todo, updates, otherProjects, newUpdates, loading, loadFailed, actionError } = groups;
  const known = !loading && !loadFailed;
  const nothingYet = <div className="shrink-0 border-b border-border-subtle px-[15px] py-5 text-center text-[12px] text-ink-muted">Loading…</div>;

  return (
    <>
      {loadFailed && (
        <div role="alert" className="flex shrink-0 items-center gap-2.5 border-b border-border-subtle bg-err-bg px-[15px] py-2.5 text-[12px] text-ink">
          Some notifications could not be loaded.
          <button type="button" onClick={groups.reload} className={cn(LINK, "ml-auto whitespace-nowrap")}>Try again</button>
        </div>
      )}
      {actionError && (
        <div role="alert" className="shrink-0 border-b border-border-subtle bg-err-bg px-[15px] py-2.5 text-[12px] text-ink">{actionError}</div>
      )}

      <section aria-label="To do" className="flex shrink-0 flex-col">
        <div className={SECTION}>
          To do
          {todo.length > 0 && <span className="rounded-full bg-err px-[7px] py-px font-money text-[10px] text-white">{todo.length}</span>}
        </div>
        {(allTodo ? todo : todo.slice(0, TODO_ROWS)).map((row) => (
          <TodoRow key={row.key} row={row} preview={preview} onRead={() => groups.markRead(row)} onNavigate={onNavigate} />
        ))}
        {todo.length === 0 && loading && nothingYet}
        {todo.length === 0 && known && <Nothing title="Nothing to do" hint="Approvals and notices to confirm show here." />}
        {preview && <ShowAll total={todo.length} limit={TODO_ROWS} open={allTodo} onToggle={() => setAllTodo((v) => !v)} />}
      </section>

      <section aria-label="Updates" className="flex shrink-0 flex-col">
        <div className={SECTION}>
          Updates
          {newUpdates > 0 && <span className="font-semibold text-ink-muted">{newUpdates} new</span>}
          {newUpdates > 0 && (
            <button type="button" onClick={groups.markUpdatesRead} disabled={groups.markingUpdates} className={cn(LINK, "ml-auto")}>
              {groups.markingUpdates ? "Marking…" : "Mark updates read"}
            </button>
          )}
        </div>
        {(allUpdates ? updates : updates.slice(0, UPDATE_ROWS)).map((row) => (
          <UpdateRow key={row.key} row={row} preview={preview} onRead={() => groups.markRead(row)} onNavigate={onNavigate} />
        ))}
        {otherProjects > 0 && (allUpdates || updates.length <= UPDATE_ROWS) && (
          <Link to="/projects" onClick={onNavigate} className="shrink-0 border-b border-border-subtle bg-surface p-2.5 text-center text-[12px] font-[650] text-primary hover:bg-surface-dim">
            {otherProjects} more {otherProjects === 1 ? "project has" : "projects have"} new updates
          </Link>
        )}
        {updates.length === 0 && loading && nothingYet}
        {updates.length === 0 && otherProjects === 0 && known && <Nothing title="No updates yet" hint="News about your projects and cases shows here." />}
        {preview && <ShowAll total={updates.length} limit={UPDATE_ROWS} open={allUpdates} onToggle={() => setAllUpdates((v) => !v)} />}
      </section>
    </>
  );
}
