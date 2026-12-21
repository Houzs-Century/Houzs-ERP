// ----------------------------------------------------------------------------
// Confirm the ticked drafts of a list in one press (owner 2026-11-04). Each goes
// through the same `/:id/post` the row's own Confirm uses, one after another, and
// one refusal does not stop the rest: the summary names what stayed a draft, and
// what was confirmed but did not reach the ledger.
// ----------------------------------------------------------------------------
import { useState } from 'react';
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { writeFailed } from './mutation-error';
import { useConfirm } from '../components/ConfirmDialog';
import { useNotify } from '../components/NotifyDialog';

type Named = { doc: string; reason: string };
/** `unposted` are confirmed (they are in `done` too) but have no ledger entry. */
export type ConfirmOutcome = { done: string[]; failed: Named[]; unposted: Named[] };
/** What one answered confirm says: why it did not count, and why it is not in the ledger. */
export type ConfirmAnswer = { problem: string | null; ledgerGap: string | null };

/** In turn, not at once: a post moves stock and payables, and drafts in a list
 *  often bill the same receipt line, so the second must see the first's result. */
export async function confirmInTurn<R>(rows: readonly R[], docOf: (r: R) => string, post: (r: R) => Promise<ConfirmAnswer>, onStart: (n: number) => void): Promise<ConfirmOutcome> {
  const out: ConfirmOutcome = { done: [], failed: [], unposted: [] };
  for (const [i, r] of rows.entries()) {
    onStart(i + 1);
    try {
      const { problem, ledgerGap } = await post(r);
      if (problem) out.failed.push({ doc: docOf(r), reason: problem });
      else out.done.push(docOf(r));
      if (!problem && ledgerGap) out.unposted.push({ doc: docOf(r), reason: ledgerGap });
    } catch (e) {
      out.failed.push({ doc: docOf(r), reason: e instanceof Error ? e.message : 'Something went wrong.' });
    }
  }
  return out;
}

const eachNamedOnce = (rows: readonly Named[]): string =>
  rows.map((f) => (f.reason.startsWith(f.doc) ? f.reason : `${f.doc}: ${f.reason}`)).join('\n');

export function confirmSummary(noun: string, o: ConfirmOutcome): { title: string; body: string; tone: 'info' | 'error' } {
  const title = `${o.done.length} of ${o.done.length + o.failed.length} confirmed`;
  const parts: string[] = [];
  if (o.failed.length > 0) parts.push(`Not confirmed:\n${eachNamedOnce(o.failed)}`);
  if (o.unposted.length > 0) parts.push(`Confirmed, but not in the ledger yet:\n${eachNamedOnce(o.unposted)}\nTell finance: these still need their journal.`);
  if (parts.length === 0) return { title, body: `Every ticked ${noun} is confirmed.`, tone: 'info' };
  return { title, body: parts.join('\n\n'), tone: 'error' };
}

type Spec<R> = {
  noun: string;
  body: string;
  pathOf: (r: R) => string;
  docOf: (r: R) => string;
  problemOf: (res: unknown) => string | null;
  ledgerGapOf: (res: unknown) => string | null;
  refresh: QueryKey[];
  onDone: () => void;
};

export function useBatchConfirm<R>(spec: Spec<R>) {
  const qc = useQueryClient();
  const askConfirm = useConfirm();
  const notify = useNotify();
  const [progress, setProgress] = useState({ at: 0, of: 0 });
  const run = useMutation({
    mutationFn: (rows: R[]) => confirmInTurn(rows, spec.docOf, async (r) => {
      const res = await authedFetch<unknown>(spec.pathOf(r), { method: 'PATCH' });
      return { problem: spec.problemOf(res), ledgerGap: spec.ledgerGapOf(res) };
    }, (at) => setProgress({ at, of: rows.length })),
    onSuccess: async (o) => {
      for (const queryKey of spec.refresh) void qc.invalidateQueries({ queryKey });
      spec.onDone();
      await notify(confirmSummary(spec.noun, o));
    },
    onError: writeFailed,
  });
  const confirm = async (rows: R[]) => {
    if (rows.length === 0) return;
    const many = rows.length === 1 ? spec.noun : `${spec.noun}s`;
    if (await askConfirm({ title: `Confirm ${rows.length} ${many}?`, body: spec.body, confirmLabel: `Confirm ${rows.length}` })) run.mutate(rows);
  };
  return { confirm, confirming: run.isPending, progressLabel: `Confirming ${progress.at} of ${progress.of}…` };
}
