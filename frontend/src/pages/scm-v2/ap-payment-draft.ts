import { readScmHandoff, writeScmHandoff } from '../../lib/scmHandoffStorage';
import type { PayTo } from './pv-pay-to';

/** The address parameter that names one half-filled AP payment. */
export const AP_DRAFT_PARAM = 'keep';
const MAX_KEPT = 5;

export type ApPaymentDraft = {
  payeeName: string;
  supplierId: string;
  creditAccountCode: string;
  voucherDate: string;
  notes: string;
  payTo: PayTo;
  bankChargeSen: number;
  tfDueDate: string;
  tfInterestSen: number | null;
  currencyOverride: string | null;
  exchangeRate: string;
  rateSource: 'auto' | 'rate' | 'myr';
  myrPaidSen: number | null;
  allocAmounts: Record<string, number>;
  advanceSen: number;
};

type Kept = Array<{ id: string; draft: ApPaymentDraft }>;

const readAll = (): Kept => readScmHandoff<Kept>('apPaymentDraft') ?? [];

/** What was typed on this AP payment when one of its bills was opened; null
 *  for a new payment. Left in place, since React may run an initializer twice. */
export const readApPaymentDraft = (id: string | null): ApPaymentDraft | null =>
  id == null ? null : readAll().find((k) => k.id === id)?.draft ?? null;

/** Keeps a half-filled AP payment for the way back from a bill. False when the
 *  browser refuses the write, so the page still asks before it is lost. */
export const keepApPaymentDraft = (id: string, draft: ApPaymentDraft): boolean =>
  writeScmHandoff<Kept>('apPaymentDraft', [{ id, draft }, ...readAll().filter((k) => k.id !== id)].slice(0, MAX_KEPT));

export const dropApPaymentDraft = (id: string | null): void => {
  const all = readAll();
  if (all.some((k) => k.id === id)) writeScmHandoff<Kept>('apPaymentDraft', all.filter((k) => k.id !== id));
};
