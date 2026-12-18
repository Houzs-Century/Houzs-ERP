import { useMemo, useState, useSyncExternalStore } from "react";
import { api } from "../../api/client";
import { useQuery } from "../../hooks/useQuery";
import { getActiveCompanySnapshot, subscribeActiveCompany } from "../../lib/activeCompany";
import { createAddress, patchAddress } from "./mail-actions";

/** The active company, as the sidebar sees it — company-scoped mail queries
 *  re-key on this so their counts follow the top-right company selector. */
function useActiveCompanyId(): number | null {
  return useSyncExternalStore(subscribeActiveCompany, getActiveCompanySnapshot, getActiveCompanySnapshot);
}

export type UnassignedMailbox = {
  address: string;
  addressId: string | null;
  label: string;
  state: "inactive" | "unregistered";
  threads: number;
  unread: number;
  lastMessageAt: string;
};

export type UnassignedSummary = { mailboxes: UnassignedMailbox[]; threads: number; unread: number };

export type UnassignedThread = {
  id: string;
  mailboxAddress: string;
  subject: string;
  counterpartyEmail: string;
  counterpartyName: string;
  lastMessageAt: string;
  lastSnippet: string;
  messageCount: number;
  unread: boolean;
  hasAttachment?: boolean;
};

type ThreadPage = { threads: UnassignedThread[]; total: number; hasMore: boolean };

export type MailAssignee =
  | { kind: "person"; userId: number; userName: string }
  | { kind: "dept"; dept: string };

export const UNASSIGNED_KEY = "/api/mail-center/unassigned";
const THREADS_KEY = "/api/mail-center/unassigned/threads";
const PAGE = 50;
const MAX_PAGE = 500;

/** One line for a mailbox that holds mail nobody can reach. */
export function heldMailText(m: Pick<UnassignedMailbox, "threads" | "unread">): string {
  const threads = `${m.threads} ${m.threads === 1 ? "thread" : "threads"}`;
  return m.unread > 0 ? `${threads}, ${m.unread} unread` : `${threads}, all opened`;
}

/** What went wrong, without the HTTP status the API client prefixes. */
export function mailErrorText(e: unknown, fallback: string): string {
  const text = e instanceof Error ? e.message.replace(/^\d+:\s*/, "") : "";
  return text || fallback;
}

/** The mailboxes holding unreachable mail. Only a mail admin may ask. */
export function useUnassignedSummary(enabled: boolean) {
  const company = useActiveCompanyId();
  return useQuery<UnassignedSummary>(UNASSIGNED_KEY, () => api.get(UNASSIGNED_KEY), [company], { enabled });
}

/** The Unassigned folder: the summary, the thread list for the picked mailbox, and the two fixes. */
export function useUnassignedMail(q: string) {
  const summary = useUnassignedSummary(true);
  const [mailbox, setMailbox] = useState<string | null>(null);
  const [size, setSize] = useState(PAGE);
  const [busy, setBusy] = useState<string | null>(null);

  const company = useActiveCompanyId();
  const url = useMemo(() => {
    const p = new URLSearchParams({ pageSize: String(size) });
    if (mailbox != null) p.set("mailbox", mailbox);
    if (q.trim()) p.set("q", q.trim());
    return `${THREADS_KEY}?${p.toString()}`;
  }, [mailbox, q, size]);
  const list = useQuery<ThreadPage>(THREADS_KEY, () => api.get(url), [url, company], { keepPreviousData: true });

  function pick(address: string | null) {
    setMailbox(address);
    setSize(PAGE);
  }

  async function run(address: string, work: () => Promise<unknown>): Promise<void> {
    setBusy(address);
    try {
      await work();
      if (mailbox === address) pick(null);
      summary.reload();
      list.reload();
    } finally {
      setBusy(null);
    }
  }

  return {
    mailboxes: summary.data?.mailboxes ?? [],
    summaryLoading: summary.loading,
    summaryError: summary.error,
    threads: list.data?.threads ?? [],
    total: list.data?.total ?? 0,
    hasMore: !!list.data?.hasMore && size < MAX_PAGE,
    listLoading: list.loading,
    listError: list.error,
    mailbox,
    pick,
    busy,
    loadMore: () => setSize((n) => Math.min(n + PAGE, MAX_PAGE)),
    reactivate: (m: UnassignedMailbox) =>
      run(m.address, () => {
        if (!m.addressId) throw new Error("This address has no mailbox to switch on.");
        return patchAddress(m.addressId, { active: true });
      }),
    register: (m: UnassignedMailbox, to: MailAssignee) =>
      run(m.address, () =>
        createAddress(
          m.address,
          to.kind === "person"
            ? { assignedUserId: to.userId, assignedUserName: to.userName }
            : { assignedDept: to.dept, label: `${to.dept} Team` },
        ),
      ),
  };
}

type PersonRow = { id: number; name?: string | null; email?: string | null; status?: string };
type DeptRow = { id: number; name: string };

/** Who a newly registered mailbox can be given to. */
export function useMailAssignees() {
  const people = useQuery<{ users: PersonRow[] }>("/api/users", () => api.get("/api/users"));
  const depts = useQuery<{ departments: DeptRow[] }>("/api/departments", () => api.get("/api/departments"));
  return useMemo(
    () => ({
      people: (people.data?.users ?? [])
        .filter((u) => u.status === "active")
        .map((u) => ({ id: u.id, name: u.name || u.email || `User #${u.id}` }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      departments: (depts.data?.departments ?? []).map((d) => d.name),
    }),
    [people.data, depts.data],
  );
}

/** Reads the `person:<id>` / `dept:<name>` value of the assignee select. */
export function parseAssignee(value: string, people: Array<{ id: number; name: string }>): MailAssignee | null {
  if (value.startsWith("dept:")) {
    const dept = value.slice(5);
    return dept ? { kind: "dept", dept } : null;
  }
  if (value.startsWith("person:")) {
    const person = people.find((p) => String(p.id) === value.slice(7));
    return person ? { kind: "person", userId: person.id, userName: person.name } : null;
  }
  return null;
}
