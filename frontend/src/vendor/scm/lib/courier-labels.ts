import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { tms } from '../../../lib/tmsClient';
import { mayHaveGoneThrough, useStillOpen } from './courier-booking';
import { canCancelParcel } from './courier-cancel';
import type { Parcel } from './courier-parcels';
import { serviceConfirm, serviceNotify } from './dialog-service';
import { writeFailedAs } from './mutation-error';
import { deliverPdfBlob } from './pdf-common';

export type LabelFile = { courier: 'SPX'; contentType: string; base64: string; doIds: string[] };
export type NotPrinted = { doId: string; doNumber: string | null; message: string; canPrintAnyway: boolean };
export type Labels = { files: LabelFile[]; notPrinted: NotPrinted[] };

/** How many labels the TMS gives in one press. */
export const LABELS_MAX = 100;

/** Whether a parcel has a label: SPX gave it a tracking number and it is not cancelled. */
export const canPrintLabel = (p: Pick<Parcel, 'doStatus' | 'status' | 'trackingNo'>): boolean =>
  p.trackingNo !== null && p.status !== 'CANCELLED' && p.doStatus !== 'CANCELLED';

/** Whether staff can tick a parcel: there is something to do with it. */
export const canTickParcel = (p: Parcel): boolean => canPrintLabel(p) || canCancelParcel(p);
export const TOO_MANY_LABELS = `At most ${LABELS_MAX} labels at a time. Untick some parcels.`;

const NO_ANSWER = 'No label arrived. Nothing was changed, so it is safe to print again.';

function whyNoLabel(e: unknown): string {
  if (mayHaveGoneThrough(e) && (e as { code?: unknown }).code == null) return NO_ANSWER;
  return e instanceof Error ? e.message : 'The label could not be loaded.';
}

const askLabels = (doIds: readonly string[], printAnyway: boolean) => tms.post<Labels>('/parcels/labels', { doIds, printAnyway }, { idempotencyKey: null });
export const nameOf = (p: Pick<NotPrinted, 'doNumber'>): string => p.doNumber ?? 'A postage DO';
export const labelsWord = (n: number): string => `${n.toLocaleString('en-MY')} label${n === 1 ? '' : 's'}`;
const LISTED = 8;
const linesOf = (parcels: readonly NotPrinted[]): string => [
  ...parcels.slice(0, LISTED).map((p) => `${nameOf(p)}: ${p.message}`),
  ...(parcels.length > LISTED ? [`And ${parcels.length - LISTED} more.`] : []),
].join('\n');

/** The question before a label is printed for a parcel that may still be cancelled. */
export const printAnywayQuestion = (parcels: readonly NotPrinted[]) => ({
  title: `${parcels.length === 1 ? '1 parcel' : `${parcels.length} parcels`} may still be cancelled`,
  body: `${linesOf(parcels)}\n\nPrint ${parcels.length === 1 ? 'its label' : 'their labels'} anyway?`,
  confirmLabel: 'Print anyway',
  cancelLabel: parcels.length === 1 ? 'Leave it out' : 'Leave them out',
});

/**
 * Gets the labels of these parcels. `ask` hears which ones may still be cancelled and says whether to print them anyway.
 * When that second call fails, the labels already here are kept and those parcels are listed with the reason.
 */
export async function getLabels(doIds: readonly string[], ask: (parcels: readonly NotPrinted[]) => Promise<boolean>): Promise<Labels> {
  const first = await askLabels(doIds, false);
  const doubtful = first.notPrinted.filter((p) => p.canPrintAnyway);
  if (doubtful.length === 0 || !await ask(doubtful)) return first;
  const others = first.notPrinted.filter((p) => !p.canPrintAnyway);
  try {
    const second = await askLabels(doubtful.map((p) => p.doId), true);
    return { files: [...first.files, ...second.files], notPrinted: [...others, ...second.notPrinted] };
  } catch (e) {
    const message = whyNoLabel(e);
    return { files: first.files, notPrinted: [...others, ...doubtful.map((p) => ({ ...p, message }))] };
  }
}

/** Opens one file of labels in the print dialog of the browser. */
export function printLabelFile(labels: Labels, index: number): void {
  const file = labels.files[index]!;
  const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
  const part = labels.files.length > 1 ? ` ${index + 1} of ${labels.files.length}` : '';
  deliverPdfBlob(new Blob([bytes], { type: file.contentType }), `${file.courier} labels${part}.pdf`, 'print');
}

/** The result of a press in words. A file holds at most 30 labels, so a big press gives several, each with its own button. */
export function labelWords({ files, notPrinted }: Labels) {
  const ready = files.reduce((n, f) => n + f.doIds.length, 0);
  const refused = notPrinted.length > 0 ? `, ${notPrinted.length} without a label` : '';
  let before = 0;
  const buttons = files.map((f) => {
    const from = before + 1;
    before += f.doIds.length;
    if (files.length === 1) return 'Print again';
    return from === before ? `Print label ${from}` : `Print labels ${from}-${before}`;
  });
  return {
    title: `${labelsWord(ready)} ready to print${refused}.`,
    hint: files.length > 1 ? `The labels come in ${files.length} files. Print each one with its button.` : null,
    buttons,
    problems: notPrinted.map((p) => ({ doId: p.doId, name: nameOf(p), text: p.message })),
  };
}

/** Prints the labels of ticked parcels. The first file opens by itself; `labels` stays for the box above the list until staff
 * close it, or `forgetFilesWith` takes it away for a parcel that may be cancelled. */
export function usePrintLabels(onReady: () => void) {
  const stillOpen = useStillOpen();
  const [labels, setLabels] = useState<Labels | null>(null);
  const get = useMutation({
    mutationFn: (doIds: readonly string[]) => getLabels(doIds, (parcels) => serviceConfirm(printAnywayQuestion(parcels))),
    onMutate: () => setLabels(null),
    onSuccess: (now) => {
      if (!stillOpen()) {
        void serviceNotify({ title: 'The labels were not printed', body: 'You left Courier Shipment before they were ready. Go back and print them again.', tone: 'error' });
        return;
      }
      setLabels(now);
      onReady();
      if (now.files.length > 0) printLabelFile(now, 0);
    },
    onError: (e) => writeFailedAs('The labels were not printed')(new Error(whyNoLabel(e))),
  });
  return {
    print: (doIds: readonly string[]) => get.mutate(doIds),
    printing: get.isPending,
    labels,
    printFile: (index: number) => { if (labels) printLabelFile(labels, index); },
    clear: () => setLabels(null),
    forgetFilesWith: (doId: string) => setLabels((was) => (was?.files.some((f) => f.doIds.includes(doId)) ? null : was)),
  };
}

/** Shows the result box when labels come: the button is under a long list, and the box is above it. */
export function useShowResult(labels: Labels | null) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (labels && el && 'scrollIntoView' in el) el.scrollIntoView({ block: 'center' });
  }, [labels]);
  return box;
}
export type LabelPrinting = ReturnType<typeof usePrintLabels>;
