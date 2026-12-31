import { useInMemoryOnly } from "../lib/phonePlace";
import { useEffect, useMemo, useRef, useState } from "react";
import { useUnsavedWork } from "../lib/unsavedWork";
import { api } from "../api/client";
import { MobileVirtualList } from "./MobileVirtualList";
import { useQuery } from "../hooks/useQuery";
import { usePeopleNames } from "../hooks/peopleReads";
import { OutboxResend } from "../pages/MailCenter/OutboxResend";
import { useToast } from "../hooks/useToast";
import { MobileMailUnassigned } from "./MobileMailUnassigned";
import { useConfirm } from "../vendor/scm/components/ConfirmDialog";
import { useDebouncedValue } from "../vendor/scm/lib/hooks";
import { formatDate } from "../lib/utils";
import { useAuth } from "../auth/AuthContext";
import { pickDefaultFromAddress } from "../pages/MailCenter/mail-from-default";
import { OVERVIEW_TAB, mailboxChipLabel, resolveDeptTab, tabMailboxAddresses } from "../pages/MailCenter/mail-dept-tabs";
import { useDeptTabs } from "../pages/MailCenter/MailDeptTabs";
import { MobileDeptChips, MobileDeptOverview } from "./MobileMailDeptTabs";
import { deliveryLabel, deliveryTone, announceSent, type DeliveryStatus, type DeliveryTone } from "../pages/MailCenter/mail-delivery";

const DELIVERY_TONE_COLORS: Record<DeliveryTone, string> = { bad: "var(--hz-dk-err, #b42318)", waiting: "var(--hz-dk-accent, #b54708)", good: "var(--hz-dk-synced, #067647)" };
import {
  fetchOutbox,
  fetchOutboxDetail,
  patchThreadAssignment,
  createLabel,
  type OutboxRow,
  type OutboxDetail,
} from "../pages/MailCenter/mail-actions";
import {
  type MailLabel,
  LABEL_PALETTE,
  labelColorMap,
  colorForLabel,
  chipStyle,
} from "../pages/MailCenter/mail-labels";
import {
  pickMailAttachments,
  attachmentPayload,
  humanSize,
  type OutboundAttachment,
} from "../pages/MailCenter/mail-attach-files";
import {
  MAIL_ATTACH_MAX_COUNT,
  MAIL_ATTACH_MAX_TOTAL_BYTES,
} from "../pages/MailCenter/mail-attachments";
import { skippedAttachmentNote, type SkippedAttachment } from "../pages/MailCenter/mail-skipped-attachments";
import { parseRecipients, firstInvalid, addRecipients } from "../pages/MailCenter/mail-recipients";
import { RecipientPicker } from "../pages/MailCenter/RecipientPicker";
import { RecipientSuggestInput } from "../pages/MailCenter/RecipientSuggestInput";
import { agoLabel, alreadyRepliedFrom, replyAllCc, useReplyingHeartbeat, type AlreadyReplied, type ReplyingPerson } from "../pages/MailCenter/mail-reply-parts";
import { EMAIL_FRAME_SANDBOX_MEASURABLE, emailSrcDoc } from "../pages/MailCenter/mail-email-frame";
import { MobileMessageAcks, MobileNeedsAck, MobilePendingAcks, MobileReadBy } from "./MobileMailAcks";
import type { AckState, ThreadReaders } from "../pages/MailCenter/mail-acks";
import { MobileVisibility } from "./MobileMailPersonal";
import { reachTagOf, useMailVisibility } from "../pages/MailCenter/mail-sidebar";
import { MailNoticeBar } from "../pages/MailCenter/mail-notices";
import "./mobile.css";
import { fmtDate, fmtDateTime, fmtTime as fmtClock } from "../../../shared/src/vendor/shared/format";
import { mytDayOf, todayMyt } from "../vendor/scm/lib/dates";
import { openLoadedTab } from "../lib/openLoadedTab";
import { Paperclip } from "lucide-react";
import { isImageAttachment, useAttachmentPreviewUrl } from "../pages/MailCenter/mail-attach-preview";
import type { ThreadFilePreview } from "../pages/MailCenter/ThreadFileChips";
import { FullPageButton } from "./FullPageButton";


type Thread = {
  id: string;
  mailboxAddress: string;
  subject: string;
  counterpartyEmail: string;
  counterpartyName: string;
  status: string;
  assignedToUserId?: number | null;
  assignedToName?: string | null;
  lastMessageAt: string;
  lastDirection: string;
  lastSnippet: string;
  messageCount: number;
  unread: boolean;
  starred: boolean;
  labels: string[];
  hasOutbound: boolean;
  hasAttachment: boolean;
  attachmentCount: number;
  attachments: ThreadFilePreview[];
  createdAt: string;
  trashedAt?: string | null;
};

type Attachment = {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  contentId?: string;
  url: string;
};

type ThreadsPage = {
  threads: Thread[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
};

type Message = {
  id: string;
  threadId: string;
  direction: string;
  fromAddress: string;
  fromName: string;
  toAddresses: string[];
  ccAddresses: string[];
  subject: string;
  textBody: string;
  htmlBody: string;
  sentAt: string;
  receivedAt: string;
  createdAt: string;
  deliveryStatus?: DeliveryStatus;
  deliveryReason?: string | null;
  attachments?: Attachment[];
  skippedAttachments?: SkippedAttachment[];
  acks?: AckState[];
  ackRequestId?: string | null;
  sentByName?: string;
};

type ThreadDetail = { thread: Thread; readers?: ThreadReaders; messages: Message[]; replying?: ReplyingPerson[] };

type MailAddress = {
  id: string;
  address: string;
  label: string;
  active: boolean;
  assignedUserId?: string | number | null;
  assignedUserName?: string | null;
  assignedDept?: string | null;
  departmentId?: number | null;
  departmentName?: string | null;
  ownerDepartmentId?: number | null;
  ownerDepartmentName?: string | null;
};

type Folder =
  | "inbox"
  | "starred"
  | "sent"
  | "sentbyme"
  | "autosent"
  | "unassigned"
  | "drafts"
  | "archive"
  | "trash";
type ComposeMode = "new" | "reply" | "replyall" | "forward";

const FOLDERS: [Folder, string][] = [
  ["inbox", "Inbox"],
  ["starred", "Starred"],
  ["sent", "Sent"],
  ["sentbyme", "Sent by me"],
  ["autosent", "Auto-sent"],
  ["drafts", "Drafts"],
  ["archive", "Archive"],
  ["trash", "Trash"],
];

const AV_COLORS = ["#16695f", "#a16a2e", "#2a6f9e", "#7a5c86", "#b45309", "#0e7490"];
const avColor = (s: string) => AV_COLORS[(s || "?").charCodeAt(0) % AV_COLORS.length];
const initials = (s: string) =>
  (s || "?")
    .trim()
    .split(/\s+/)
    .map((w) => w[0] || "")
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";

function chipColors(label: string, catalog: Map<string, string>): [string, string] {
  const s = chipStyle(colorForLabel(label, catalog));
  return [s.backgroundColor, s.color];
}

const fmtTime = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(+d)) return "";
  const day = mytDayOf(d.toISOString());
  if (day === todayMyt()) return fmtClock(d);
  if (day === todayMyt(-1)) return "Yesterday";
  return fmtDate(d);
};

const fmtMsgTime = (m: Message): string => {
  const iso = m.direction === "outbound" ? m.sentAt || m.createdAt : m.receivedAt || m.createdAt;
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(+d)) return "";
  return fmtDateTime(d);
};

const fmtBytes = (n: number): string => {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

/** Mail Center — folders, mailbox switcher, search, thread reader + compose. */
export function MobileMailCenter({ onBack, initialOpenId }: { onBack?: () => void; initialOpenId: string | null }) {
  const { user } = useAuth();
  const [folder, setFolder] = useState<Folder>("inbox");
  const [mailbox, setMailbox] = useState<string>("all");
  const vis = useMailVisibility();
  const myAddress = vis?.myAddress ?? null;
  const [q, setQ] = useState("");
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(initialOpenId);
  useInMemoryOnly(openId !== initialOpenId, "view");
  const [compose, setCompose] = useState<{ mode: ComposeMode } | null>(null);

  const { data: addresses } = useQuery<MailAddress[]>("/api/mail-center/addresses", () => api.get("/api/mail-center/addresses"), []);

  const ownAlias = (user?.email_alias ?? "").trim().toLowerCase();

  const activeAddresses = useMemo(() => {
    const list = (addresses ?? []).filter((a) => a.active);
    if (
      ownAlias &&
      !list.some((a) => (a.address || "").toLowerCase() === ownAlias)
    ) {
      return [
        {
          id: `own-alias:${ownAlias}`,
          address: ownAlias,
          label: "My email",
          active: true,
          assignedUserId: user?.id ?? null,
        } as MailAddress,
        ...list,
      ];
    }
    return list;
  }, [addresses, ownAlias, user?.id]);

  const realAddresses = useMemo(() => (addresses ?? []).filter((a) => a.active), [addresses]);
  const deptView = useDeptTabs(realAddresses);
  const [deptPick, setDeptPick] = useState<string | null>(null);
  const deptTab = resolveDeptTab(deptPick, deptView.tabs, deptView.companyScope, deptView.myDepartmentIds);
  const pickDept = (id: string) => {
    setMailbox("all");
    setDeptPick(id);
  };

  const userDefaultFrom = useMemo(
    () => ownAlias || pickDefaultFromAddress(activeAddresses, user),
    [activeAddresses, user, ownAlias],
  );
  const { data: labelCatalog } = useQuery<MailLabel[]>("/api/mail-center/labels", () => api.get("/api/mail-center/labels"), []);
  const colorMap = useMemo(() => labelColorMap(labelCatalog ?? []), [labelCatalog]);

  const LIST_PAGE_SIZE = 50;
  const debouncedQ = useDebouncedValue(q, 300);
  const usesThreadList = folder !== "drafts" && folder !== "autosent" && folder !== "unassigned";
  const folders: [Folder, string][] = vis?.manage ? [...FOLDERS, ["unassigned", "Unassigned"]] : FOLDERS;
  const listQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (folder === "inbox") params.set("status", "open");
    else if (folder === "archive") params.set("status", "closed");
    else if (folder === "starred") params.set("starred", "1");
    else if (folder === "sent") params.set("sent", "1");
    else if (folder === "sentbyme") params.set("sentBy", "me");
    else if (folder === "trash") params.set("status", "trashed");
    if (mailbox !== "all") params.set("mailbox", mailbox);
    else {
      const addrs = tabMailboxAddresses(deptTab, deptView.tabs);
      if (addrs) params.set("mailboxes", addrs.length ? addrs.join(",") : "__none__");
    }
    if (labelFilter) params.set("label", labelFilter);
    const needle = debouncedQ.trim();
    if (needle) params.set("q", needle);
    return params.toString();
  }, [folder, mailbox, deptTab, deptView.tabs, labelFilter, debouncedQ]);
  const onOverview = usesThreadList && mailbox === "all" && deptTab === OVERVIEW_TAB;

  const [threads, setThreads] = useState<Thread[]>([]);
  const [threadsQuery, setThreadsQuery] = useState("");
  const [listTotal, setListTotal] = useState(0);
  const [listPage, setListPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const listGenerationRef = useRef(0);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const reload = () => setReloadKey((key) => key + 1);

  useEffect(() => {
    const generation = ++listGenerationRef.current;
    loadMoreAbortRef.current?.abort();
    loadMoreAbortRef.current = null;
    setLoadingMore(false);
    setLoadMoreError(null);
    if (!usesThreadList) {
      setThreads([]);
      setListTotal(0);
      setHasMore(false);
      setLoading(false);
      setError(null);
      return;
    }

    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    const params = new URLSearchParams(listQuery);
    params.set("page", "1");
    params.set("pageSize", String(LIST_PAGE_SIZE));
    void api
      .get<ThreadsPage>(`/api/mail-center/threads?${params.toString()}`, {
        signal: ctrl.signal,
      })
      .then((data) => {
        if (ctrl.signal.aborted || generation !== listGenerationRef.current) return;
        setThreads(Array.isArray(data.threads) ? data.threads : []);
        setThreadsQuery(listQuery);
        setListTotal(Number(data.total ?? 0));
        setListPage(1);
        setHasMore(!!data.hasMore);
      })
      .catch((reason) => {
        if (ctrl.signal.aborted || generation !== listGenerationRef.current) return;
        setThreads([]);
        setThreadsQuery(listQuery);
        setListTotal(0);
        setHasMore(false);
        setError(reason instanceof Error ? reason.message : "Couldn't load mail.");
      })
      .finally(() => {
        if (!ctrl.signal.aborted && generation === listGenerationRef.current) {
          setLoading(false);
        }
      });

    return () => {
      ctrl.abort();
      loadMoreAbortRef.current?.abort();
    };
  }, [folder, listQuery, reloadKey]);

  const loadMore = async () => {
    if (loadingMore || loadMoreAbortRef.current || !hasMore || !usesThreadList) return;
    const generation = listGenerationRef.current;
    const ctrl = new AbortController();
    loadMoreAbortRef.current = ctrl;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const nextPage = listPage + 1;
      const params = new URLSearchParams(listQuery);
      params.set("page", String(nextPage));
      params.set("pageSize", String(LIST_PAGE_SIZE));
      const data = await api.get<ThreadsPage>(
        `/api/mail-center/threads?${params.toString()}`,
        { signal: ctrl.signal },
      );
      if (ctrl.signal.aborted || generation !== listGenerationRef.current) return;
      setThreads((previous) => [
        ...previous,
        ...(Array.isArray(data.threads) ? data.threads : []),
      ]);
      setListTotal(Number(data.total ?? 0));
      setListPage(nextPage);
      setHasMore(!!data.hasMore);
    } catch (reason) {
      if (ctrl.signal.aborted || generation !== listGenerationRef.current) return;
      setLoadMoreError(reason instanceof Error ? reason.message : "Couldn't load more mail.");
    } finally {
      if (loadMoreAbortRef.current === ctrl) {
        loadMoreAbortRef.current = null;
        setLoadingMore(false);
      }
    }
  };

  const searching =
    usesThreadList && q.trim().length > 0 &&
    (q.trim() !== debouncedQ.trim() || loading);
  const listBusy =
    usesThreadList && (loading || searching || threadsQuery !== listQuery);

  if (openId) {
    return (
      <MailThread
        threadId={openId}
        colorMap={colorMap}
        catalog={labelCatalog ?? []}
        onBack={() => {
          if (initialOpenId && onBack) return onBack();
          setOpenId(null);
          reload();
        }}
        onCompose={(mode) => setCompose({ mode })}
        composeFor={compose}
        clearCompose={() => setCompose(null)}
        onSent={() => {
          setCompose(null);
          reload();
        }}
        addresses={activeAddresses}
        defaultFrom={userDefaultFrom}
      />
    );
  }

  if (compose) {
    return (
      <MailCompose
        mode={compose.mode}
        addresses={activeAddresses}
        defaultFrom={userDefaultFrom}
        onClose={() => setCompose(null)}
        onSent={() => {
          setCompose(null);
          reload();
        }}
      />
    );
  }

  return (
    <div className="hz-m hz-mail" style={{ display: "flex", flexDirection: "column", height: "100%", position: "relative", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 9 }}>
          {onBack ? (
            <span onClick={onBack} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700, color: "var(--hz-c-primary)", cursor: "pointer" }}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="var(--hz-dk-primary, #16695f)" strokeWidth="2" strokeLinecap="round"><path d="M3 6h18M3 12h18M3 18h18" /></svg>
              Menu
            </span>
          ) : <span />}
          <span style={{ marginLeft: "auto", marginRight: 8 }}><FullPageButton /></span>
          <button
            onClick={() => setCompose({ mode: "new" })}
            className="tinybtn"
            style={{ background: "var(--hz-c-primary)", borderColor: "var(--hz-dk-primary, #16695f)", color: "#fff", display: "flex", alignItems: "center", gap: 5 }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
            New
          </button>
        </div>
        <div className="scr-title" style={{ marginBottom: 9 }}>Mail Center</div>
        <MailNoticeBar className="mb-2" />

        <select
          value={mailbox}
          onChange={(e) => setMailbox(e.target.value)}
          className="cal-sel"
          style={{ marginBottom: 9 }}
        >
          {myAddress && <option value={myAddress}>My mailbox · {myAddress}</option>}
          <option value="all">All mailboxes</option>
          {activeAddresses.filter((a) => a.address.toLowerCase() !== myAddress).map((a) => (
            <option key={a.id} value={a.address}>
              {a.address}
              {reachTagOf(vis, a.address, a.assignedUserId != null) ? ` · ${reachTagOf(vis, a.address, a.assignedUserId != null)}` : ""}
            </option>
          ))}
        </select>
        <MobileVisibility />

        <div className="searchbar" style={{ marginBottom: 9 }}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--mut2)" strokeWidth="2" strokeLinecap="round">
            <circle cx="11" cy="11" r="7" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search mail &middot; sender &middot; subject"
            aria-label="Search all mail"
          />
          {searching && (
            <span role="status" aria-live="polite" style={{ marginLeft: "auto", fontSize: 10.5, fontWeight: 700, color: "var(--hz-c-primary)", whiteSpace: "nowrap" }}>
              Searching…
            </span>
          )}
        </div>

        <MobileDeptChips tabs={deptView.tabs} current={mailbox === "all" ? deptTab : ""} companyScope={deptView.companyScope} onSelect={pickDept} />
        <div className="chips" style={{ display: "flex", gap: 7, overflowX: "auto" }}>
          {folders.map(([f, label]) => (
            <button key={f} className={"chip" + (folder === f ? " on" : "")} onClick={() => setFolder(f)}>
              {label}
            </button>
          ))}
        </div>

        {usesThreadList && (labelCatalog ?? []).length > 0 && (
          <div className="chips" style={{ display: "flex", gap: 7, overflowX: "auto", marginTop: 7 }}>
            {(labelCatalog ?? []).map((l) => {
              const [bg, fg] = chipColors(l.name, colorMap);
              const on = labelFilter === l.name;
              return (
                <button
                  key={l.id}
                  className={"chip" + (on ? " on" : "")}
                  aria-pressed={on}
                  onClick={() => setLabelFilter(on ? null : l.name)}
                  style={on ? undefined : { background: bg, color: fg }}
                >
                  {l.name}
                </button>
              );
            })}
          </div>
        )}
      </header>

      <div className="scroll hz-scroll" style={{ padding: "11px 12px" }}>
        {!onOverview && listBusy && <Muted>{searching ? `Searching for “${q.trim()}”…` : "Loading…"}</Muted>}
        {!onOverview && !listBusy && error && <Muted tone="error">Couldn't load mail. {error}</Muted>}
        {!listBusy && !error && folder === "drafts" && (
          <div className="empty">
            <div className="empty-t">No drafts here</div>
            <div className="empty-s">Drafts are kept on the desktop app only.</div>
          </div>
        )}
        {folder === "autosent" && <OutboxList q={debouncedQ.trim()} />}
        {folder === "unassigned" && <MobileMailUnassigned q={debouncedQ} onOpen={setOpenId} />}
        {usesThreadList && <MobilePendingAcks onOpen={setOpenId} />}
        {onOverview && <MobileDeptOverview tabs={deptView.tabs} now={Date.now()} error={deptView.summaryError} onOpen={pickDept} />}
        {!onOverview && !listBusy && !error && usesThreadList && threads.length === 0 && (
          <div className="empty">
            <div className="empty-t">No messages</div>
            <div className="empty-s">{folder === "trash" ? "Trash is empty." : `Nothing in ${folder}.`}</div>
          </div>
        )}
        {!onOverview && !listBusy && !error && usesThreadList && threads.length > 0 && (
          <>
            <MobileVirtualList
              items={threads}
              getKey={(t) => t.id}
              estimateHeight={74}
              gap={8}
              renderItem={(t) => (
                <ThreadRow key={t.id} t={t} colorMap={colorMap} onOpen={() => setOpenId(t.id)} />
              )}
            />
            {hasMore && (
              <div style={{ padding: "14px 0 4px", textAlign: "center" }}>
                <button
                  type="button"
                  className="tinybtn"
                  onClick={loadMore}
                  disabled={loadingMore}
                  aria-label={`Load more mail. ${threads.length} of ${listTotal} loaded.`}
                >
                  {loadingMore ? "Loading…" : `Load more (${threads.length} of ${listTotal})`}
                </button>
              </div>
            )}
            {loadMoreError && (
              <div role="alert" style={{ padding: "10px 12px", textAlign: "center", fontSize: 11.5, color: "var(--red)" }}>
                Couldn't load more mail. Please try again.
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ThreadFileNames({ firstFile, fileCount }: { firstFile: ThreadFilePreview; fileCount: number }) {
  const otherFileCount = fileCount - 1;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, minWidth: 0 }}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0, maxWidth: "75%", border: "1px solid var(--hz-c-border-subtle)", borderRadius: 999, padding: "3px 9px", fontSize: 11.5, color: "var(--hz-c-ink)" }}>
        <Paperclip aria-hidden="true" size={12} style={{ flex: "none", color: "var(--hz-c-ink-muted)" }} />
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{firstFile.filename}</span>
      </span>
      {otherFileCount > 0 && <span style={{ flex: "none", fontSize: 11.5, color: "var(--hz-c-ink-muted)" }}>+{otherFileCount}</span>}
    </div>
  );
}

function ThreadRow({ t, colorMap, onOpen }: { t: Thread; colorMap: Map<string, string>; onOpen: () => void }) {
  const who = t.counterpartyName || t.counterpartyEmail || "(unknown)";
  return (
    <div
      onClick={onOpen}
      style={{ display: "flex", gap: 11, background: "var(--hz-c-surface)", border: `1px solid ${t.unread ? "var(--hz-dk-primary-line, #bcdcd7)" : "var(--hz-dk-border, #e3e6e0)"}`, borderRadius: 13, padding: "11px 12px", cursor: "pointer" }}
    >
      <div style={{ width: 38, height: 38, flex: "none", borderRadius: "50%", background: avColor(who), color: "#fff", fontSize: 13, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>
        {initials(who)}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: t.unread ? 800 : 600, color: "var(--hz-c-ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{who}</span>
          {t.starred && (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="var(--hz-dk-accent, #d8a85a)" stroke="var(--hz-dk-accent, #d8a85a)" strokeWidth="1.5" style={{ flex: "none" }}>
              <path d="M12 2l3 6 6 .9-4.5 4.3 1 6-5.5-3-5.5 3 1-6L3 8.9 9 8Z" />
            </svg>
          )}
          {t.hasAttachment && <Paperclip role="img" aria-label="Has attachment" size={12} style={{ flex: "none", color: "var(--hz-c-ink-muted)" }} />}
          {t.mailboxAddress && (
            <span title={t.mailboxAddress} style={{ flex: "none", maxWidth: 90, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 10, color: "var(--hz-c-ink-muted)", background: "var(--hz-c-surface-dim, #f1f3ef)", borderRadius: 999, padding: "1px 7px" }}>
              {mailboxChipLabel(t.mailboxAddress)}
            </span>
          )}
          <span className="money" style={{ fontSize: 10, color: "var(--hz-c-ink-soft)", flex: "none", whiteSpace: "nowrap" }}>{fmtTime(t.lastMessageAt)}</span>
        </div>
        <div style={{ fontSize: 12.5, fontWeight: t.unread ? 700 : 500, color: "var(--hz-c-ink)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {t.lastDirection === "outbound" ? "You: " : ""}
          {t.subject}
          {t.messageCount > 1 && <span style={{ color: "var(--hz-c-ink-soft)", fontWeight: 600 }}> ({t.messageCount})</span>}
        </div>
        <div style={{ fontSize: 11.5, color: "var(--hz-c-ink-muted)", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.lastSnippet}</div>
        {t.attachments.length > 0 && <ThreadFileNames firstFile={t.attachments[0]} fileCount={t.attachmentCount} />}
        {t.labels.length > 0 && (
          <div style={{ display: "flex", gap: 5, marginTop: 6, flexWrap: "wrap" }}>
            {t.labels.map((l) => {
              const [bg, fg] = chipColors(l, colorMap);
              return (
                <span key={l} className="rbadge" style={{ background: bg, color: fg }}>
                  {l}
                </span>
              );
            })}
          </div>
        )}
      </div>
      {t.unread && <span style={{ width: 8, height: 8, flex: "none", borderRadius: "50%", background: "var(--hz-c-primary)", marginTop: 6 }} />}
    </div>
  );
}

function MailThread({
  threadId,
  colorMap,
  catalog,
  onBack,
  onCompose,
  composeFor,
  clearCompose,
  onSent,
  addresses,
  defaultFrom,
}: {
  threadId: string;
  colorMap: Map<string, string>;
  catalog: MailLabel[];
  onBack: () => void;
  onCompose: (mode: ComposeMode) => void;
  composeFor: { mode: ComposeMode } | null;
  clearCompose: () => void;
  onSent: () => void;
  addresses: MailAddress[];
  defaultFrom: string;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [labelOpen, setLabelOpen] = useState(false);
  const { data, loading, error, reload } = useQuery<ThreadDetail>("/api/mail-center/threads/:",
    () => api.get(`/api/mail-center/threads/${threadId}`),
    [threadId],
  );
  const { people: users } = usePeopleNames("mail");

  const thread = data?.thread;
  const messages = data?.messages ?? [];
  useEffect(() => {
    const t = setInterval(reload, 20_000);
    return () => clearInterval(t);
  }, [reload]);

  if (composeFor && (composeFor.mode === "reply" || composeFor.mode === "replyall")) {
    return (
      <MailReply
        thread={thread}
        replyAll={composeFor.mode === "replyall"}
        messages={messages}
        replying={data?.replying ?? []}
        onClose={clearCompose}
        onSent={() => {
          clearCompose();
          reload();
          onSent();
        }}
        addresses={addresses}
      />
    );
  }
  if (composeFor && composeFor.mode === "forward") {
    return (
      <MailCompose
        mode="forward"
        addresses={addresses}
        defaultFrom={defaultFrom}
        seed={buildForwardSeed(thread, messages)}
        onClose={clearCompose}
        onSent={() => {
          clearCompose();
          onSent();
        }}
      />
    );
  }

  const trashed = thread?.trashedAt != null;
  const closed = thread?.status === "closed";

  const patch = async (body: Record<string, unknown>, ok: string, err: string) => {
    if (!thread || busy) return;
    setBusy(true);
    try {
      await api.patch(`/api/mail-center/threads/${thread.id}`, body);
      toast.success(ok);
      reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : err);
    } finally {
      setBusy(false);
    }
  };

  const toggleStar = () =>
    patch({ starred: !thread?.starred }, thread?.starred ? "Star removed." : "Starred.", "Couldn't update star.");

  const archive = () =>
    closed
      ? patch({ status: "open" }, "Moved to Inbox.", "Couldn't move to Inbox.")
      : patch({ status: "closed" }, "Archived.", "Couldn't archive.");

  const markUnread = () => patch({ unread: true }, "Marked as unread.", "Couldn't update.");

  const assign = async (value: string) => {
    if (!thread || busy) return;
    const picked = users.find((u) => String(u.id) === value);
    const assignedToUserId = value ? Number(value) : null;
    const assignedToName = picked ? picked.name : null;
    setBusy(true);
    try {
      const ok = await patchThreadAssignment(thread.id, assignedToUserId, assignedToName);
      if (!ok) {
        toast.error("Couldn't assign this conversation. Please try again.");
        return;
      }
      toast.success(assignedToName ? `Assigned to ${assignedToName}.` : "Assignment cleared.");
      reload();
    } finally {
      setBusy(false);
    }
  };

  const trash = async () => {
    if (!thread || busy) return;
    if (trashed) {
      await patch({ trashed: false }, "Restored from Trash.", "Couldn't restore.");
      return;
    }
    const okConfirm = await confirm({
      title: "Move to Trash?",
      body: "This conversation moves to the Trash folder. You can restore it from there.",
      confirmLabel: "Move to Trash",
      danger: true,
    });
    if (!okConfirm) return;
    await patch({ trashed: true }, "Moved to Trash.", "Couldn't move to Trash.");
    onBack();
  };

  const chips = thread?.labels ?? [];
  const applyLabel = async (name: string) => {
    if (!thread || busy) return;
    const clean = name.trim();
    if (!clean || chips.some((l) => l.toLowerCase() === clean.toLowerCase())) {
      setLabelOpen(false);
      return;
    }
    setBusy(true);
    try {
      if (!colorMap.has(clean.toLowerCase())) {
        await createLabel(clean, LABEL_PALETTE[0].value);
      }
      await api.patch(`/api/mail-center/threads/${thread.id}`, { labels: [...chips, clean] });
      reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't add label.");
    } finally {
      setBusy(false);
      setLabelOpen(false);
    }
  };
  const removeLabel = async (name: string) => {
    if (!thread || busy) return;
    setBusy(true);
    try {
      await api.patch(`/api/mail-center/threads/${thread.id}`, {
        labels: chips.filter((l) => l.toLowerCase() !== name.toLowerCase()),
      });
      reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't remove label.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="hz-m" style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div className="hdr-row">
          <button onClick={onBack} className="back">
            <span className="chev">&#8249;</span> Mail
          </button>
          {thread && (
            <div style={{ display: "flex", gap: 7 }}>
              <button onClick={toggleStar} disabled={busy} className="tinybtn" style={thread.starred ? { color: "var(--hz-dk-accent, #d8a85a)" } : undefined}>
                {thread.starred ? "★ Starred" : "☆ Star"}
              </button>
              <button onClick={archive} disabled={busy} className="tinybtn">
                {closed ? "Move to Inbox" : "Archive"}
              </button>
            </div>
          )}
        </div>
        {thread && (
          <div style={{ fontSize: 20, fontWeight: 800, color: "var(--ink)", marginTop: 8, lineHeight: 1.2, letterSpacing: "-.01em" }}>{thread.subject}</div>
        )}

        {thread && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 7, alignItems: "center" }}>
            {chips.map((l) => {
              const [bg, fg] = chipColors(l, colorMap);
              return (
                <span key={l} className="spill" style={{ display: "inline-flex", alignItems: "center", gap: 5, background: bg, color: fg }}>
                  {l}
                  <span
                    role="button"
                    aria-label={`Remove label ${l}`}
                    onClick={() => !busy && removeLabel(l)}
                    style={{ cursor: busy ? "default" : "pointer", opacity: 0.75, fontSize: 12, lineHeight: 1 }}
                  >
                    &times;
                  </span>
                </span>
              );
            })}
            <button
              onClick={() => setLabelOpen(true)}
              disabled={busy}
              className="tinybtn"
              style={{ borderStyle: "dashed", height: 22, padding: "0 9px" }}
            >
              + Label
            </button>
            <button onClick={markUnread} disabled={busy} className="tinybtn" style={{ height: 22, padding: "0 9px" }}>
              Mark unread
            </button>
            <button
              onClick={trash}
              disabled={busy}
              className="tinybtn"
              style={{ height: 22, padding: "0 9px", background: "var(--hz-dk-err-bg, #fbf1f0)", borderColor: "var(--hz-dk-err-line, #e3c4c1)", color: "var(--hz-c-err)" }}
            >
              {trashed ? "Restore" : "Trash"}
            </button>
          </div>
        )}

        {thread && (
          <div style={{ display: "flex", alignItems: "center", gap: 7, marginTop: 8 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: "var(--mut)", flex: "none" }}>Assign to</span>
            <select
              aria-label="Assign to"
              className="cal-sel"
              style={{ flex: 1, minWidth: 0, height: 28, fontSize: 12, padding: "0 8px" }}
              value={thread.assignedToUserId != null ? String(thread.assignedToUserId) : ""}
              onChange={(e) => assign(e.target.value)}
              disabled={busy || users.length === 0}
            >
              <option value="">Unassigned</option>
              {users.map((u) => (
                <option key={String(u.id)} value={String(u.id)}>
                  {u.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <MobileReadBy readers={data?.readers} />
      </header>

      <div className="scroll" style={{ padding: 14 }}>
        {loading && <Muted>Loading&#8230;</Muted>}
        {!loading && error && <Muted tone="error">Couldn't load this thread. {error}</Muted>}
        {!loading && !error && messages.length === 0 && <Muted>No messages in this thread.</Muted>}
        {!loading &&
          !error &&
          messages.map((m) => <MessageBubble key={m.id} m={m} onAcked={reload} />)}
      </div>

      {thread && (
        <footer className="actbar">
          <div style={{ display: "flex", gap: 7 }}>
            <button onClick={() => onCompose("reply")} className="btn" style={{ flex: 1, fontSize: 13.5, padding: "13px 6px" }}>
              Reply
            </button>
            <button
              onClick={() => onCompose("replyall")}
              className="btn"
              style={{ flex: 1, fontSize: 13.5, padding: "13px 6px", background: "var(--hz-c-surface)", color: "var(--hz-c-primary)", border: "1.5px solid var(--hz-c-primary)" }}
            >
              Reply all
            </button>
            <button
              onClick={() => onCompose("forward")}
              className="btn"
              style={{ flex: 1, fontSize: 13.5, padding: "13px 6px", background: "var(--hz-c-surface)", color: "var(--hz-c-primary)", border: "1.5px solid var(--hz-c-primary)" }}
            >
              Forward
            </button>
          </div>
        </footer>
      )}

      {labelOpen && (
        <LabelPicker
          catalog={catalog}
          applied={chips}
          onPick={applyLabel}
          onClose={() => setLabelOpen(false)}
        />
      )}
    </div>
  );
}

function LabelPicker({
  catalog,
  applied,
  onPick,
  onClose,
}: {
  catalog: MailLabel[];
  applied: string[];
  onPick: (name: string) => void;
  onClose: () => void;
}) {
  const [custom, setCustom] = useState("");
  const appliedLc = new Set(applied.map((l) => l.toLowerCase()));
  const available = catalog.filter((l) => !appliedLc.has((l.name ?? "").toLowerCase()));
  return (
    <div
      onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 2000, background: "rgba(0,0,0,0.32)", display: "flex", alignItems: "flex-end" }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="hz-m so-card"
        style={{ width: "100%", borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, padding: "16px 16px calc(env(safe-area-inset-bottom) + 18px)", maxHeight: "70vh", overflowY: "auto", marginBottom: 0 }}
      >
        <div className="eyebrow" style={{ marginBottom: 3 }}>Labels</div>
        <div style={{ fontSize: 16, fontWeight: 800, color: "var(--ink)", marginBottom: 12 }}>Add label</div>
        {available.length === 0 && <Muted>No other labels. Type one below.</Muted>}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 7, marginBottom: 14 }}>
          {available.map((l) => (
            <button
              key={l.id}
              onClick={() => onPick(l.name)}
              className="tinybtn"
              style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 32, padding: "0 12px", background: "var(--hz-c-surface)", fontSize: 12.5 }}
            >
              <span style={{ width: 9, height: 9, borderRadius: "50%", background: l.color || "#767b6e", flex: "none" }} />
              {l.name}
            </button>
          ))}
        </div>
        <label className="fld" style={{ flexDirection: "row", gap: 8, alignItems: "stretch" }}>
          <input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="New label&#8230;"
            className="fld-i"
            style={{ flex: 1 }}
          />
          <button
            onClick={() => custom.trim() && onPick(custom.trim())}
            disabled={!custom.trim()}
            className="btn"
            style={{ width: "auto", padding: "0 18px", opacity: custom.trim() ? 1 : 0.55 }}
          >
            Add
          </button>
        </label>
      </div>
    </div>
  );
}

function MessageBubble({ m, onAcked }: { m: Message; onAcked: () => void }) {
  const out = m.direction === "outbound";
  const who = out ? m.fromName || "You" : m.fromName || m.fromAddress || "Sender";
  const atts = m.attachments ?? [];
  const rawHtml = m.htmlBody?.trim() || (looksLikeHtml(m.textBody) ? (m.textBody || "").trim() : "");
  const plain = rawHtml ? "" : m.textBody?.trim() || stripHtml(m.htmlBody);
  return (
    <div style={{ display: "flex", gap: 10, marginBottom: 14 }}>
      <div style={{ width: 34, height: 34, flex: "none", borderRadius: "50%", background: out ? "#15161a" : avColor(who), color: "#fff", fontSize: 12, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>
        {initials(who)}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
          <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--hz-c-ink)" }}>{who}</span>
          {!out && m.fromAddress && (
            <span style={{ fontSize: 10, color: "var(--hz-c-ink-soft)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.fromAddress}</span>
          )}
          {deliveryLabel(m.deliveryStatus) && (
            <span style={{ fontSize: 10, fontWeight: 700, flex: "none", color: DELIVERY_TONE_COLORS[deliveryTone(m.deliveryStatus)] }}>{deliveryLabel(m.deliveryStatus)}</span>
          )}
          {m.deliveryStatus === "failed" && m.deliveryReason && (
            <span title={m.deliveryReason} style={{ fontSize: 10, color: "var(--hz-dk-err, #b91c1c)", overflowWrap: "anywhere" }}>Why: {m.deliveryReason}</span>
          )}
          <span style={{ fontSize: 10, color: "var(--hz-c-ink-soft)", marginLeft: "auto", flex: "none" }}>{fmtMsgTime(m)}</span>
        </div>
        {rawHtml ? (
          <div style={{ background: out ? "var(--hz-c-primary-soft)" : "var(--hz-c-surface-2)", borderRadius: 11, padding: "6px 8px", marginTop: 5 }}>
            <HtmlBody html={rawHtml} attachments={atts} />
          </div>
        ) : (
          <div style={{ fontSize: 13, lineHeight: 1.6, color: "var(--hz-c-ink-secondary)", marginTop: 5, background: out ? "var(--hz-c-primary-soft)" : "var(--hz-c-surface-2)", borderRadius: 11, padding: "11px 12px", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
            {plain || "(empty)"}
          </div>
        )}
        {atts.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
            {atts.map((a) => (
              <AttachmentChip key={a.id} a={a} />
            ))}
          </div>
        )}
        {skippedAttachmentNote(m.skippedAttachments) && (
          <div data-testid="skipped-attachments-note" style={{ fontSize: 11.5, lineHeight: 1.5, color: "var(--hz-c-warning-text)", marginTop: 8 }}>
            {skippedAttachmentNote(m.skippedAttachments)}
          </div>
        )}
        <MobileMessageAcks acks={m.acks} ackRequestId={m.ackRequestId} onAcked={onAcked} />
      </div>
    </div>
  );
}

function HtmlBody({ html, attachments }: { html: string; attachments: Attachment[] }) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [doc, setDoc] = useState<string>(() => emailSrcDoc(html, MOBILE_EMAIL_HEAD));

  const inlineImgs = useMemo(
    () => attachments.filter((a) => a.contentId && /^image\//i.test(a.contentType || "")),
    [attachments],
  );

  useEffect(() => {
    let revoked = false;
    const made: string[] = [];
    (async () => {
      let out = html;
      if (inlineImgs.length > 0 && /cid:/i.test(html)) {
        for (const a of inlineImgs) {
          const cid = (a.contentId || "").replace(/^<|>$/g, "");
          if (!cid) continue;
          try {
            const url = await api.fetchBlobUrl(a.url);
            if (revoked) {
              URL.revokeObjectURL(url);
              return;
            }
            made.push(url);
            const esc = cid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            out = out.replace(new RegExp(`cid:${esc}`, "gi"), url);
          } catch {
          }
        }
      }
      if (!revoked) setDoc(emailSrcDoc(out, MOBILE_EMAIL_HEAD));
    })();
    return () => {
      revoked = true;
      for (const u of made) URL.revokeObjectURL(u);
    };
  }, [html, inlineImgs]);

  return (
    <iframe
      ref={frameRef}
      title="Email"
      sandbox={EMAIL_FRAME_SANDBOX_MEASURABLE}
      srcDoc={doc}
      style={{ width: "100%", border: "none", background: "transparent", minHeight: 60 }}
      onLoad={(e) => {
        try {
          const d = e.currentTarget.contentWindow?.document;
          if (d) e.currentTarget.style.height = `${Math.min(d.body.scrollHeight + 16, 4000)}px`;
        } catch {
        }
      }}
    />
  );
}

function AttachmentChip({ a }: { a: Attachment }) {
  const toast = useToast();
  const open = async () => {
    try {
      await openLoadedTab(() => api.fetchBlobUrl(a.url), 60_000, a.filename);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't open attachment.");
    }
  };
  return (
    <div
      onClick={open}
      style={{ border: "1px solid var(--hz-c-border-subtle)", borderRadius: 11, padding: "10px 12px", display: "flex", alignItems: "center", gap: 9, cursor: "pointer" }}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--hz-dk-accent, #a16a2e)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 8 12 17a4 4 0 0 1-6-6l9-9a3 3 0 0 1 4 4l-9 9" />
      </svg>
      <span style={{ flex: 1, minWidth: 0, fontSize: 12, fontWeight: 600, color: "var(--hz-c-ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.filename}</span>
      {a.sizeBytes > 0 && <span style={{ fontSize: 10.5, color: "var(--hz-c-ink-soft)", flex: "none" }}>{fmtBytes(a.sizeBytes)}</span>}
      <span style={{ fontSize: 11, fontWeight: 700, color: "var(--hz-c-accent)", flex: "none" }}>Download</span>
    </div>
  );
}

function MailReply({
  thread,
  replyAll,
  messages,
  replying,
  onClose,
  onSent,
  addresses,
}: {
  thread: Thread | undefined;
  replyAll: boolean;
  messages: Message[];
  replying: ReplyingPerson[];
  onClose: () => void;
  onSent: () => void;
  addresses: MailAddress[];
}) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [from, setFrom] = useState(thread?.mailboxAddress || "");
  const [files, setFiles] = useState<OutboundAttachment[]>([]);
  useUnsavedWork(files.length > 0);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [needsAck, setNeedsAck] = useState(false);
  const last = messages.length > 0 ? messages[messages.length - 1] : null;
  const ours = addresses.map((a) => a.address);
  /* Editable To / Cc / Bcc (owner 2026-11-21); "Reply all" starts Cc filled. */
  const [to, setTo] = useState(thread?.counterpartyEmail ?? "");
  const [cc, setCc] = useState(() => (replyAll ? replyAllCc(last, thread?.counterpartyEmail ?? "", ours) : ""));
  const [bcc, setBcc] = useState("");
  const [showCopies, setShowCopies] = useState(replyAll);
  const [clash, setClash] = useState<AlreadyReplied | null>(null);
  useReplyingHeartbeat(thread?.id ?? null, text.trim().length > 0);
  const subject = /^re:/i.test(thread?.subject ?? "") ? thread?.subject ?? "" : `Re: ${thread?.subject ?? ""}`;

  const send = async (force: boolean) => {
    if (!thread) return;
    if (!text.trim()) {
      toast.error("Message body is empty.");
      return;
    }
    const bad = firstInvalid(to) ?? firstInvalid(cc) ?? firstInvalid(bcc);
    if (bad || parseRecipients(to).length === 0) {
      toast.error(bad ? `Not a valid email address: ${bad}` : "Enter a recipient.");
      return;
    }
    setSending(true);
    try {
      const res = await api.post<{ queued?: boolean; limitReached?: boolean }>(`/api/mail-center/threads/${thread.id}/reply`, {
        text: text.trim(),
        to: parseRecipients(to),
        cc: parseRecipients(cc),
        bcc: parseRecipients(bcc),
        afterMessageId: last?.id ?? null,
        force,
        ...(needsAck ? { needsAck: true } : {}),
        fromAddress: from || undefined,
        ...(files.length > 0 ? { attachments: attachmentPayload(files) } : {}),
      });
      announceSent(toast, res, "Reply sent.");
      onSent();
    } catch (e) {
      const hit = alreadyRepliedFrom(e);
      if (hit) {
        setClash(hit);
        return;
      }
      toast.error(e instanceof Error ? e.message : "Couldn't send reply.");
    } finally {
      setSending(false);
    }
  };

  return (
    <ComposeShell title={replyAll ? "Reply all" : "Reply"} onClose={onClose} onSend={() => void send(false)} sending={sending || clash != null}>
      {replying.length > 0 && (
        <div role="status" style={{ background: "var(--warn-bg, var(--hz-dk-warning-bg, #f8ecd9))", color: "var(--warn, var(--hz-dk-accent, #9a5a12))", borderRadius: 10, padding: "10px 12px", fontSize: 13 }}>
          <b>{replying.map((p) => p.name).join(", ")}</b> {replying.length === 1 ? "is" : "are"} writing a reply to this conversation now. Check with them before you reply too.
        </div>
      )}
      {clash && (
        <div role="alert" style={{ border: "1px solid var(--err, var(--hz-dk-err, #a3392b))", borderRadius: 10, padding: "10px 12px", fontSize: 13 }}>
          <b>{clash.by}</b> replied {agoLabel(clash.at, Date.now())}, while you were writing. <b>Yours has not been sent.</b>
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button type="button" className="btn-ghost" style={{ flex: 1 }} disabled={sending} onClick={onClose}>Discard mine</button>
            <button type="button" className="btn" style={{ flex: 1 }} disabled={sending} onClick={() => void send(true)}>Send mine too</button>
          </div>
        </div>
      )}
      <label className="fld">
        <span className="fld-l">To</span>
        <RecipientSuggestInput inputClassName="fld-i" value={to} onChange={setTo} placeholder="name@example.com" disabled={sending} invalid={false} />
      </label>
      {!showCopies ? (
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" onClick={() => setShowCopies(true)} className="tinybtn" style={{ borderStyle: "dashed" }}>
            Cc / Bcc
          </button>
        </div>
      ) : (
        <>
          <label className="fld">
            <span className="fld-l">Cc</span>
            <RecipientSuggestInput inputClassName="fld-i" value={cc} onChange={setCc} placeholder="cc@example.com" disabled={sending} invalid={false} />
          </label>
          <label className="fld">
            <span className="fld-l">Bcc</span>
            <RecipientSuggestInput inputClassName="fld-i" value={bcc} onChange={setBcc} placeholder="bcc@example.com" disabled={sending} invalid={false} />
          </label>
        </>
      )}
      <FromPicker addresses={addresses} value={from} onChange={setFrom} />
      <label className="fld">
        <span className="fld-l">Subject</span>
        <input className="fld-i" value={subject} disabled readOnly />
      </label>
      <label className="fld">
        <span className="fld-l">Message</span>
        <textarea className="fld-i" value={text} onChange={(e) => setText(e.target.value)} rows={8} style={{ resize: "none" }} placeholder="Write your reply&#8230;" />
      </label>
      <AttachRow
        files={files}
        error={attachError}
        disabled={sending}
        onFiles={setFiles}
        onError={setAttachError}
      />
      <MobileNeedsAck checked={needsAck} onChange={setNeedsAck} disabled={sending} />
    </ComposeShell>
  );
}

function MobilePickedAttachment({ file, onRemove }: { file: OutboundAttachment; onRemove: () => void }) {
  const previewUrl = useAttachmentPreviewUrl(file);
  const label = (
    <>
      {previewUrl && isImageAttachment(file) && (
        <img src={previewUrl} alt="" style={{ width: 22, height: 22, borderRadius: 4, objectFit: "cover", flex: "none" }} />
      )}
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file.name}</span>
    </>
  );
  return (
    <span className="spill" style={{ display: "inline-flex", alignItems: "center", gap: 5, maxWidth: "100%", minHeight: 32 }}>
      {previewUrl ? (
        <a
          href={previewUrl}
          target="_blank"
          rel="noopener noreferrer"
          style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0, color: "inherit", textDecoration: "underline" }}
        >
          {label}
        </a>
      ) : (
        label
      )}
      <span style={{ opacity: 0.7, flex: "none" }}>{humanSize(file.size)}</span>
      <span
        role="button"
        aria-label={`Remove ${file.name}`}
        onClick={onRemove}
        style={{ cursor: "pointer", opacity: 0.75, fontSize: 16, lineHeight: 1, padding: "4px 6px", flex: "none" }}
      >
        &times;
      </span>
    </span>
  );
}

function AttachRow({
  files,
  error,
  disabled,
  onFiles,
  onError,
}: {
  files: OutboundAttachment[];
  error: string | null;
  disabled: boolean;
  onFiles: (files: OutboundAttachment[]) => void;
  onError: (error: string | null) => void;
}) {
  const total = files.reduce((sum, f) => sum + f.size, 0);
  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (picked.length === 0) return;
    onError(null);
    const result = await pickMailAttachments(picked, files);
    if (!result.ok) {
      onError(result.error);
      return;
    }
    onFiles(result.files);
  };
  return (
    <div className="fld">
      <span className="fld-l">
        Attachments ({files.length}/{MAIL_ATTACH_MAX_COUNT} &middot; {humanSize(total)} of{" "}
        {humanSize(MAIL_ATTACH_MAX_TOTAL_BYTES)})
      </span>
      <input
        type="file"
        multiple
        accept="image/*,application/pdf"
        aria-label="Attach images or PDF files"
        className="fld-i"
        disabled={disabled}
        onChange={pick}
        style={{ padding: "9px 10px", fontSize: 12 }}
      />
      {files.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 7 }}>
          {files.map((f, i) => (
            <MobilePickedAttachment
              key={`${f.name}-${i}`}
              file={f}
              onRemove={() => {
                onFiles(files.filter((_, index) => index !== i));
                onError(null);
              }}
            />
          ))}
        </div>
      )}
      {error && (
        <p role="alert" style={{ fontSize: 11, color: "var(--hz-c-err)", marginTop: 6 }}>{error}</p>
      )}
    </div>
  );
}

function MailCompose({
  mode,
  addresses,
  defaultFrom,
  seed,
  onClose,
  onSent,
}: {
  mode: ComposeMode;
  addresses: MailAddress[];
  defaultFrom: string;
  seed?: { subject: string; body: string };
  onClose: () => void;
  onSent: () => void;
}) {
  const toast = useToast();
  const [to, setTo] = useState("");
  const [showCopies, setShowCopies] = useState(false);
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [files, setFiles] = useState<OutboundAttachment[]>([]);
  useUnsavedWork(files.length > 0);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [fromOverride, setFromOverride] = useState("");
  const from =
    (fromOverride &&
      addresses.some((a) => a.address === fromOverride) &&
      fromOverride) ||
    defaultFrom ||
    addresses[0]?.address ||
    "";
  const [subject, setSubject] = useState(seed?.subject ?? "");
  const [text, setText] = useState(seed?.body ?? "");
  const [sending, setSending] = useState(false);
  const [needsAck, setNeedsAck] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const toList = parseRecipients(to);
  const ccList = parseRecipients(cc);
  const bccList = parseRecipients(bcc);

  const send = async () => {
    if (!from) {
      toast.error("Choose a mailbox to send from.");
      return;
    }
    if (toList.length === 0) {
      toast.error("Enter a recipient.");
      return;
    }
    const badAddress = firstInvalid(to) ?? firstInvalid(cc) ?? firstInvalid(bcc);
    if (badAddress) {
      toast.error(`Not a valid email address: ${badAddress}`);
      return;
    }
    if (!subject.trim()) {
      toast.error("Enter a subject.");
      return;
    }
    if (!text.trim()) {
      toast.error("Message body is empty.");
      return;
    }
    setSending(true);
    try {
      const res = await api.post<{ queued?: boolean; limitReached?: boolean }>("/api/mail-center/compose", {
        fromAddress: from,
        to: toList,
        ...(ccList.length ? { cc: ccList } : {}),
        ...(bccList.length ? { bcc: bccList } : {}),
        subject: subject.trim(),
        text: text.trim(),
        ...(files.length > 0 ? { attachments: attachmentPayload(files) } : {}),
        ...(needsAck ? { needsAck: true } : {}),
      });
      announceSent(toast, res, "Email sent.");
      onSent();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't send email.");
    } finally {
      setSending(false);
    }
  };

  return (
    <>
    <ComposeShell title={mode === "forward" ? "Forward" : "New email"} onClose={onClose} onSend={send} sending={sending}>
      <FromPicker addresses={addresses} value={from} onChange={setFromOverride} />
      <label className="fld">
        <span className="fld-l">To</span>
        <RecipientSuggestInput inputClassName="fld-i" value={to} onChange={setTo} placeholder="name@example.com" disabled={sending} invalid={false} />
      </label>
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" onClick={() => setPickerOpen(true)} className="tinybtn" style={{ borderStyle: "dashed" }}>
          Org chart
        </button>
        {!showCopies && (
          <button type="button" onClick={() => setShowCopies(true)} className="tinybtn" style={{ borderStyle: "dashed" }}>
            Cc / Bcc
          </button>
        )}
      </div>
      {showCopies && (
        <>
          <label className="fld">
            <span className="fld-l">Cc</span>
            <RecipientSuggestInput inputClassName="fld-i" value={cc} onChange={setCc} placeholder="cc@example.com" disabled={sending} invalid={false} />
          </label>
          <label className="fld">
            <span className="fld-l">Bcc</span>
            <RecipientSuggestInput inputClassName="fld-i" value={bcc} onChange={setBcc} placeholder="bcc@example.com" disabled={sending} invalid={false} />
          </label>
        </>
      )}
      <label className="fld">
        <span className="fld-l">Subject</span>
        <input className="fld-i" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" />
      </label>
      <label className="fld">
        <span className="fld-l">Message</span>
        <textarea className="fld-i" value={text} onChange={(e) => setText(e.target.value)} rows={8} style={{ resize: "none" }} placeholder="Write your email&#8230;" />
      </label>
      <AttachRow
        files={files}
        error={attachError}
        disabled={sending}
        onFiles={setFiles}
        onError={setAttachError}
      />
      <MobileNeedsAck checked={needsAck} onChange={setNeedsAck} disabled={sending} />
    </ComposeShell>
    <RecipientPicker
      open={pickerOpen}
      onClose={() => setPickerOpen(false)}
      already={[to, cc, bcc]}
      onPick={(picked, field) => {
        if (field === "cc") {
          setCc((prev) => addRecipients(prev, picked));
          setShowCopies(true);
        } else {
          setTo((prev) => addRecipients(prev, picked));
        }
      }}
    />
    </>
  );
}

function FromPicker({ addresses, value, onChange }: { addresses: MailAddress[]; value: string; onChange: (v: string) => void }) {
  return (
    <label className="fld">
      <span className="fld-l">From</span>
      <select className="fld-i" value={value} onChange={(e) => onChange(e.target.value)}>
        {addresses.length === 0 && <option value="">No mailbox available</option>}
        {addresses.map((a) => (
          <option key={a.id} value={a.address}>
            {a.address}
          </option>
        ))}
      </select>
    </label>
  );
}

function ComposeShell({
  title,
  onClose,
  onSend,
  sending,
  children,
}: {
  title: string;
  onClose: () => void;
  onSend: () => void;
  sending: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="hz-m" style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div className="hdr-row">
          <div>
            <div className="eyebrow">Compose</div>
            <div className="scr-title">{title}</div>
          </div>
          <span onClick={onClose} style={{ fontSize: 24, color: "var(--mut)", cursor: "pointer", lineHeight: 1 }}>
            &times;
          </span>
        </div>
      </header>
      <div className="scroll" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
        {children}
      </div>
      <footer className="actbar">
        <button onClick={onSend} disabled={sending} className="btn" style={{ opacity: sending ? 0.6 : 1 }}>
          {sending ? "Sending…" : "Send"}
        </button>
      </footer>
    </div>
  );
}

const OUTBOX_PAGE = 60;

function outboxTone(status: string): [string, string] {
  switch (status.toUpperCase()) {
    case "SENT":
      return ["var(--hz-dk-synced-bg, #e2f0e9)", "var(--hz-dk-synced, #15803D)"];
    case "FAILED":
      return ["var(--hz-dk-err-bg, #f8eaea)", "var(--hz-dk-err, #B91C1C)"];
    default:
      return ["var(--hz-dk-warning-bg, #f6efd9)", "var(--hz-dk-accent, #B45309)"];
  }
}

function outboxLabel(status: string): string {
  switch (status.toUpperCase()) {
    case "SENT":
      return "Sent";
    case "FAILED":
      return "Failed";
    default:
      return "Pending";
  }
}

function OutboxList({ q }: { q: string }) {
  const [items, setItems] = useState<OutboxRow[]>([]);
  const [counts, setCounts] = useState({ sent: 0, failed: 0, pending: 0 });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  useInMemoryOnly(openId !== null, "view");

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    void fetchOutbox({ q: q || undefined, limit: OUTBOX_PAGE, offset: 0 })
      .then((data) => {
        if (!live) return;
        setItems(Array.isArray(data.rows) ? data.rows : []);
        setCounts({
          sent: Number(data.counts.sent) || 0,
          failed: Number(data.counts.failed) || 0,
          pending: Number(data.counts.pending) || 0,
        });
        setHasMore(!!data.hasMore);
      })
      .catch((reason) => {
        if (!live) return;
        setItems([]);
        setHasMore(false);
        setError(reason instanceof Error ? reason.message : "Couldn't load the auto-sent log.");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [q]);

  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const data = await fetchOutbox({ q: q || undefined, limit: OUTBOX_PAGE, offset: items.length });
      setItems((previous) => [...previous, ...(Array.isArray(data.rows) ? data.rows : [])]);
      setHasMore(!!data.hasMore);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn't load more.");
    } finally {
      setLoadingMore(false);
    }
  };

  if (loading && items.length === 0) return <Muted>Loading&#8230;</Muted>;
  if (error) return <Muted tone="error">Couldn't load the auto-sent log. {error}</Muted>;

  return (
    <>
      <div style={{ fontSize: 11, color: "var(--hz-c-ink-muted)", padding: "0 2px 9px" }}>
        {counts.sent} sent &middot;{" "}
        <span style={{ color: counts.failed > 0 ? "var(--hz-dk-err, #B91C1C)" : "var(--hz-c-ink-muted)", fontWeight: counts.failed > 0 ? 800 : 400 }}>
          {counts.failed} failed
        </span>{" "}
        &middot; {counts.pending} pending
      </div>
      {items.length === 0 ? (
        <div className="empty">
          <div className="empty-t">No auto-sent emails</div>
          <div className="empty-s">{q ? "Nothing matches this search." : "The system has not sent anything yet."}</div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {items.map((it) => {
            const [bg, fg] = outboxTone(it.status);
            return (
              <div
                key={it.id}
                onClick={() => setOpenId(it.id)}
                style={{ background: "var(--hz-c-surface)", border: `1px solid ${it.status === "FAILED" ? "var(--hz-dk-err-line, #e3c4c1)" : "var(--hz-dk-border, #e3e6e0)"}`, borderRadius: 13, padding: "11px 12px", cursor: "pointer" }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, color: "var(--hz-c-ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {it.toAddress || "(no recipient)"}
                  </span>
                  <span className="money" style={{ fontSize: 10, color: "var(--hz-c-ink-soft)", flex: "none", whiteSpace: "nowrap" }}>
                    {fmtTime(it.sentAt || it.createdAt)}
                  </span>
                </div>
                <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--hz-c-ink)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {it.subject}
                </div>
                {it.snippet && (
                  <div style={{ fontSize: 11.5, color: "var(--hz-c-ink-muted)", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {it.snippet}
                  </div>
                )}
                <div style={{ display: "flex", gap: 5, marginTop: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <span className="rbadge" style={{ background: bg, color: fg }}>{outboxLabel(it.status)}</span>
                  {it.attempts > 0 && (
                    <span style={{ fontSize: 10.5, color: "var(--hz-c-ink-soft)" }}>
                      {it.attempts} attempt{it.attempts === 1 ? "" : "s"}
                    </span>
                  )}
                </div>
                {it.status === "FAILED" && it.lastError && (
                  <div style={{ fontSize: 11, color: "var(--red)", marginTop: 5, wordBreak: "break-word" }}>
                    {it.lastError}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {hasMore && items.length > 0 && (
        <div style={{ padding: "14px 0 4px", textAlign: "center" }}>
          <button type="button" className="tinybtn" onClick={loadMore} disabled={loadingMore} aria-label="Load more auto-sent emails">
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
      {openId && <OutboxSheet id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}

function OutboxSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const [data, setData] = useState<OutboxDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    void fetchOutboxDetail(id)
      .then((detail) => {
        if (live) setData(detail);
      })
      .catch((reason) => {
        if (live) setError(reason instanceof Error ? reason.message : "Couldn't open this email.");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [id]);

  const [bg, fg] = outboxTone(data?.status ?? "PENDING");
  return (
    <div
      onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 2000, background: "rgba(0,0,0,0.32)", display: "flex", alignItems: "flex-end" }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="hz-m so-card"
        style={{ width: "100%", borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, padding: "16px 16px calc(env(safe-area-inset-bottom) + 18px)", maxHeight: "80vh", overflowY: "auto", marginBottom: 0 }}
      >
        <div className="eyebrow" style={{ marginBottom: 3 }}>Auto-sent</div>
        {loading && <Muted>Loading&#8230;</Muted>}
        {!loading && error && <Muted tone="error">Couldn't open this email. {error}</Muted>}
        {!loading && !error && data && (
          <>
            <div style={{ fontSize: 16, fontWeight: 800, color: "var(--ink)", marginBottom: 6, lineHeight: 1.25 }}>{data.subject}</div>
            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
              <span className="rbadge" style={{ background: bg, color: fg }}>{outboxLabel(data.status)}</span>
              <span style={{ fontSize: 11, color: "var(--hz-c-ink-muted)" }}>To {data.toAddress || "(no recipient)"}</span>
              <span style={{ fontSize: 11, color: "var(--hz-c-ink-soft)" }}>
                {data.sentAt ? `Sent ${fmtDateTime(new Date(data.sentAt))}` : `Queued ${data.createdAt ? fmtDateTime(new Date(data.createdAt)) : "—"}`}
              </span>
              {data.attachmentNames.length > 0 && (
                <span style={{ fontSize: 11, color: "var(--hz-c-ink-soft)" }}>&middot; {data.attachmentNames.join(", ")}</span>
              )}
            </div>
            {data.status === "FAILED" && data.lastError && (
              <div style={{ background: "var(--hz-dk-err-bg, #fbf1f0)", border: "1px solid var(--hz-dk-err-line, #e3c4c1)", borderRadius: 11, padding: "9px 11px", fontSize: 11.5, color: "var(--hz-c-err)", marginBottom: 10, wordBreak: "break-word" }}>
                Error: {data.lastError}
              </div>
            )}
            {data.status === "FAILED" && (
              <div style={{ marginBottom: 10 }}>
                <OutboxResend id={id} buttonClass="tinybtn" noteClass="text-xs text-ink-muted" />
              </div>
            )}
            {data.bodyHtml ? (
              <HtmlBody html={data.bodyHtml} attachments={[]} />
            ) : (
              <div style={{ fontSize: 13, lineHeight: 1.6, color: "var(--hz-c-ink-secondary)", background: "var(--hz-c-surface-2)", borderRadius: 11, padding: "11px 12px", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                {data.bodyText || "(no content)"}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Muted({ children, tone }: { children: React.ReactNode; tone?: "error" }) {
  return (
    <div style={{ textAlign: "center", fontSize: 12, color: tone === "error" ? "var(--red)" : "var(--mut2)", padding: "30px 0" }}>{children}</div>
  );
}

function looksLikeHtml(s: string | undefined): boolean {
  return /<(?:!doctype|html|body|head|div|table|tr|td|p|br|span|a|img|style|font|center|ul|ol|li|h[1-6])[\s>/]/i.test(
    s || "",
  );
}

const MOBILE_EMAIL_HEAD = `<meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;padding:10px;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.5;color:var(--hz-dk-ink, #11140f);word-break:break-word;overflow-x:hidden;background:transparent}img{max-width:100%;height:auto}table{max-width:100%}</style>`;

function stripHtml(html: string): string {
  if (!html) return "";
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function buildForwardSeed(thread: Thread | undefined, messages: Message[]): { subject: string; body: string } {
  const base = thread?.subject ?? "";
  const subject = /^fwd:/i.test(base) ? base : `Fwd: ${base}`;
  const quoted = messages
    .map((m) => {
      const who = m.direction === "outbound" ? m.fromName || "You" : m.fromName || m.fromAddress || "Sender";
      const when = fmtMsgTime(m);
      const body = m.textBody || stripHtml(m.htmlBody);
      return `On ${when}, ${who} wrote:\n${body}`;
    })
    .join("\n\n---\n\n");
  const body = `\n\n---------- Forwarded message ----------\n${quoted}`;
  return { subject, body };
}
