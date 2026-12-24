import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { api } from "../api/client";
import { approvalPdf, type ApprovalAttach } from "./aiApprovalPdf";

type Decision = "approve" | "reject";
type Ran = { ok: boolean; done: boolean; message: string; more?: boolean };
type BulkRow = { id: string; ok: boolean; done: boolean; message: string; more?: boolean };
type BulkAnswer = { results: BulkRow[]; done: number; total: number };

/** What the page shows while something runs: a line, and how far when that is known. */
export type Working = { id?: string; text: string; done?: number; total?: number };
/** How the last action ended: one line, and each change that did not go through. */
export type Outcome = { id?: string; ok: boolean; text: string; failed: { title: string; message: string }[] };

const BASE = "/api/mcp-admin/me/approvals";
const KEEP_OPEN = "Keep this page open.";
const LIMIT = /reached the limit of/;
const PARTLY = /^Partly done/;
const textOf = (e: unknown): string => (e instanceof Error ? e.message : "The ERP did not answer.");
const first = (t: string): string => t.split("\n")[0];

/** "120 of 500 rows have run so far.", or a job's "1 of 3 steps ...", as numbers for the progress bar. */
export function rowsSoFar(message: string): { done: number; total: number } | null {
  const m = /^(\d+) of (\d+) (?:rows|steps|changes)/.exec(message);
  return m ? { done: Number(m[1]), total: Number(m[2]) } : null;
}

/**
 * Every decision on the AI approvals pages, desktop and phone: one at a time, one change per request, and a large
 * bulk change asked for part by part until all its rows have run. A click while one runs is ignored, never sent twice.
 */
export function useAiApprovalRun() {
  const qc = useQueryClient();
  const inFlight = useRef(false);
  const [working, setWorking] = useState<Working | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: ["ai-connector", "approvals"] }), [qc]);

  const toEnd = useCallback(
    async (base: string, id: string, start: { message: string; more?: boolean }, say: (m: string) => void): Promise<string> => {
      let now = start;
      let last = "";
      while (now.more) {
        if (now.message === last) throw new Error(`${first(now.message)} One row is still being worked on. Press Continue in 5 minutes.`);
        last = now.message;
        say(first(now.message));
        void refresh();
        now = await api.post<Ran>(`${base}/${encodeURIComponent(id)}/continue`);
      }
      return now.message;
    },
    [refresh],
  );

  const exclusive = useCallback(
    async (begin: string, run: () => Promise<Outcome>, id?: string): Promise<void> => {
      if (inFlight.current) return;
      inFlight.current = true;
      setOutcome(null);
      setWorking({ id, text: begin });
      try {
        setOutcome({ id, ...(await run()) });
      } catch (e) {
        setOutcome({ id, ok: false, text: textOf(e), failed: [] });
      } finally {
        inFlight.current = false;
        setWorking(null);
        void refresh();
      }
    },
    [refresh],
  );

  const decide = useCallback(
    (it: { id: string; attach?: ApprovalAttach; forOwner?: unknown }, decision: Decision, typed?: string) =>
      exclusive(decision === "approve" ? `Approving. ${KEEP_OPEN}` : "Rejecting.", async () => {
        const base = it.forOwner ? `${BASE}/delegated` : BASE;
        const url = `${base}/${encodeURIComponent(it.id)}/${decision}`;
        const pdfBase64 = decision === "approve" && it.attach ? await approvalPdf(it.attach) : undefined;
        const sent = { ...(pdfBase64 ? { pdfBase64 } : {}), ...(decision === "approve" && typed ? { typed } : {}) };
        const r = Object.keys(sent).length ? await api.post<Ran>(url, sent) : await api.post<Ran>(url);
        const text = await toEnd(base, it.id, r, (m) => setWorking({ id: it.id, text: `Approving. ${m} ${KEEP_OPEN}`, ...rowsSoFar(m) }));
        return { ok: !PARTLY.test(text), text, failed: [] };
      }, it.id),
    [exclusive, toEnd],
  );

  const decideMany = useCallback(
    (items: { id: string; title: string }[], decision: Decision) =>
      exclusive(`${decision === "approve" ? "Approving" : "Rejecting"} 1 of ${items.length}. ${KEEP_OPEN}`, async () => {
        const failed: Outcome["failed"] = [];
        const verb = decision === "approve" ? "Approving" : "Rejecting";
        let tried = 0;
        let stopped = "";
        for (const it of items) {
          setWorking({ id: it.id, text: `${verb} ${tried + 1} of ${items.length}. ${KEEP_OPEN}`, done: tried, total: items.length });
          const done = tried;
          tried += 1;
          try {
            const r = (await api.post<BulkAnswer>(`${BASE}/bulk`, { ids: [it.id], decision })).results.at(0);
            if (!r) throw new Error("The ERP did not answer.");
            const end = r.more ? await toEnd(BASE, it.id, r, (m) => setWorking({ id: it.id, text: `${verb} ${done + 1} of ${items.length}: ${m} ${KEEP_OPEN}`, done, total: items.length })) : r.message;
            if (!r.ok || PARTLY.test(end)) failed.push({ title: it.title, message: end });
          } catch (e) {
            failed.push({ title: it.title, message: `${textOf(e)} Look at it in the list before you try again.` });
          }
          if (failed.some((f) => LIMIT.test(f.message)) && tried < items.length) {
            stopped = ` Stopped at the daily limit: ${items.length - tried} left waiting.`;
            break;
          }
        }
        const good = tried - failed.length;
        return { ok: failed.length === 0, text: `${decision === "approve" ? "Approved and done" : "Rejected"}: ${good} of ${items.length}.${stopped}`, failed };
      }),
    [exclusive, toEnd],
  );

  const resume = useCallback(
    (id: string) =>
      exclusive(`Continuing. ${KEEP_OPEN}`, async () => {
        const r = await api.post<Ran>(`${BASE}/${encodeURIComponent(id)}/continue`);
        const text = await toEnd(BASE, id, r, (m) => setWorking({ id, text: `Continuing. ${m} ${KEEP_OPEN}`, ...rowsSoFar(m) }));
        return { ok: !PARTLY.test(text), text, failed: [] };
      }, id),
    [exclusive, toEnd],
  );

  const retry = useCallback(
    (items: { id: string; title: string }[]) =>
      exclusive("Checking again.", async () => {
        const failed: Outcome["failed"] = [];
        let text = "";
        for (const [i, it] of items.entries()) {
          if (items.length > 1) setWorking({ text: `Checking ${i + 1} of ${items.length} again.`, done: i, total: items.length });
          try {
            text = (await api.post<{ message: string }>(`${BASE}/${encodeURIComponent(it.id)}/retry`)).message;
          } catch (e) {
            failed.push({ title: it.title, message: textOf(e) });
          }
        }
        if (items.length === 1) return failed.length ? { ok: false, text: failed[0].message, failed: [] } : { ok: true, text, failed };
        return { ok: failed.length === 0, text: `${items.length - failed.length} of ${items.length} are ready again. Look under Waiting and press Approve.`, failed };
      }, items.length === 1 ? items[0].id : undefined),
    [exclusive],
  );

  return { working, outcome, busy: working !== null, decide, decideMany, resume, retry };
}

/** What to say on one change's own card: what is running on it, or why it did not go through. */
export function noteFor(run: Pick<AiApprovalRun, "working" | "outcome">, id: string): string {
  if (run.working) return run.working.id === id ? run.working.text : "";
  return run.outcome?.id === id && !run.outcome.ok ? run.outcome.text : "";
}

export type AiApprovalRun = ReturnType<typeof useAiApprovalRun>;
