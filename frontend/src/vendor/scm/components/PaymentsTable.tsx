// ----------------------------------------------------------------------------
// PaymentsTable — shared Houzs-pattern payments ledger.
//
// Task #105 — Commander 2026-05-27: "Edit SO 和 New SO 界面一定要一样的啊"
// New SO and Edit SO must render an IDENTICAL Payments section. This component
// was extracted verbatim from SalesOrderDetail.tsx's PaymentCard so both pages
// can reuse it without drift.
//
// Two modes:
//   - SAVED mode  (docNo: string)
//       Uses useSalesOrderPayments / useAddSalesOrderPayment /
//       useDeleteSalesOrderPayment. Each row commit POSTs to
//       /mfg-sales-orders/:docNo/payments.
//   - DRAFT mode  (docNo: null + payments + onChange)
//       Holds payments in caller-supplied local state. No API calls. Used
//       on the New SO page where the docNo doesn't exist until the SO has
//       been created. After the parent POSTs the SO, it replays each draft
//       through POST /:docNo/payments before navigating to the Detail page.
//
// Visuals + columns + method options + label→API enum mapping are identical
// across both modes.
// ----------------------------------------------------------------------------

import { ViewOriginalScan } from './ViewOriginalScan';
import { memo, useEffect, useRef, useState, type CSSProperties, type ReactNode, useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  DollarSign, Plus, Trash2, Save, FileText, Image as ImageIcon,
  Calendar as CalIcon, User as UserIcon, Tag, Pencil, Printer,
} from 'lucide-react';
import { sortByText } from '../lib/sort-options';
import { authedFetch } from '../lib/authed-fetch';
import { generateReceiptPdf, type ReceiptPdfData } from '../lib/receipt-pdf';
import { fetchPaymentSlipUrl, scanPaymentReceipt, type SlipUrlResponse } from '../lib/slip';
import { SlipUploadField } from './SlipUploadField';
import { MoneyInput } from './MoneyInput';
import { DateField } from './DateField';
import { RefundsLine } from './RefundsLine';
import { OrderMoneyPanel } from './OrderMoneyPanel';
import { BackdateRequestsPanel } from './BackdateRequestsPanel';
import { BACKDATE_REASON_ASK, REQUEST_HINT, slipDateNeedsRequest, useRaiseBackdateRequest } from '../lib/payment-backdate-queries';
import { CONVERT_LABEL, CONVERTED_METHOD, convertPicksFrom, useAddedConvertSources, useConvertSources, type ConvertSource } from '../lib/so-money-queries';
import { ConvertOrderSearch } from './ConvertOrderSearch';
import { useNotify } from './NotifyDialog';
import { useConfirm } from './ConfirmDialog';
import { todayMyt, mytDayOf } from '../lib/dates';
/* The SHARED payment-window predicate — the same function the server calls, so
   the button and the endpoint cannot disagree about whether the window is open
   (Owner 2026-07-19). */
import { paymentRowMutable, type PaymentChangeVia } from '../lib/so-field-policy';
import { checkPaymentSlipDate, paymentSlipDateWindow } from '../lib/payment-slip-date';
import { slipMissingProblem } from '../lib/payment-slip-gate';
import { useAuth as useHouzsAuth } from '../../../auth/AuthContext';
import { owesPaymentReason, paymentReasonAsk, reasonWhyFor } from '../lib/payment-reason';
import { usePrompt } from './ConfirmDialog';
import {
  PAYMENT_METHOD_CODE_TO_VALUE,
  PAYMENT_METHOD_DEFAULT_LABELS,
  paymentMethodCodeForValue,
  type PaymentMethodCode,
} from '@2990s/shared/payment-methods';
import { useAuth } from '../lib/auth';
import { useStaff, usePickableStaff } from '../lib/admin-queries';
import {
  useSalesOrderPayments,
  useAddSalesOrderPayment,
  useEditSalesOrderPayment,
  useAttachSalesOrderPaymentSlip,
  useDeleteSalesOrderPayment,
  type SoPayment,
} from '../lib/sales-order-queries';
import {
  useSoDropdownOptions, optionsOrFallback,
} from '../lib/so-dropdown-options-queries';
import { formatDate } from '../../../lib/utils';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { settleMutation, useKeyedSubmitLock } from '../../../lib/submitLock';
import detailStyles from '../../../pages/scm-v2/SalesOrderDetail.module.css';
import paymentsStyles from '../../../pages/scm-v2/Payments.module.css';
import { LoadFailed } from '../../../components/LoadFailed';
import { useUnsavedWork } from '../../../lib/unsavedWork';

import { fmtMoneySen } from '../../../../../shared/src/vendor/shared/format';
const fmtAmt = (centi: number): string =>
  (centi / 100).toLocaleString('en-MY', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });

const fmtRm = (centi: number, currency = 'MYR'): string => fmtMoneySen(centi, currency);

const ONE_SHOT_PLAN = 'One Shot';


/* Plus `converted` — money moved from a cancelled order (docs/bugs/0927/0931):
   a Sales-Order-only method that names the order it comes from. */
export type PaymentMethod = PaymentMethodCode | typeof CONVERTED_METHOD;
export type MerchantProvider = string;

export type PaymentMethodLabel = string;

/* Maintenance VALUE → ledger code, for ALL FOUR codes the ledger stores. The
   shared PAYMENT_METHOD_VALUE_TO_CODE deliberately omits Installment — that map
   is the LOCK list (the three protected L1 rows) — so it must not be the
   resolver here: an `installment` row opened for edit carries the value
   'Installment', fell through to a cash fallback, and the edit was SAVED AS
   CASH — sheet, plan and journal with it (owner 2026-09-12: 用 finance 权限改
   资料时 payment method 会跳掉去 cash; docs/bugs/0838). A value none of the four
   is refused by name — never booked as something else. */
const VALUE_TO_CODE: Readonly<Partial<Record<string, PaymentMethod>>> = Object.fromEntries(
  (Object.entries(PAYMENT_METHOD_CODE_TO_VALUE) as Array<[PaymentMethod, string]>).map(([code, value]) => [value, code]),
);

export class UnknownPaymentMethodError extends Error {
  constructor(label: string) {
    super(`Payment method "${label}" is not one of Merchant / Online / Installment / Cash / Voucher — pick the method again before saving.`);
    this.name = 'UnknownPaymentMethodError';
  }
}

export const labelToApi = (label: PaymentMethodLabel): {
  method: PaymentMethod;
  merchantProvider: MerchantProvider | null;
} => {
  if (label === CONVERT_LABEL) return { method: CONVERTED_METHOD, merchantProvider: null };
  const method = VALUE_TO_CODE[label] ?? paymentMethodCodeForValue(label);
  if (method) return { method, merchantProvider: null };
  throw new UnknownPaymentMethodError(label);
};

/** Money that left this order — a negative `converted` row following the
    converted row on the other order or the refund voucher (owner 2026-09-16). */
const isMirror = (p: SoPayment): boolean => Number(p.amount_sen) < 0;

const apiToValue = (p: SoPayment): string =>
  p.method === CONVERTED_METHOD ? CONVERT_LABEL
  : ((PAYMENT_METHOD_CODE_TO_VALUE as Partial<Record<string, string>>)[p.method] ?? String(p.method));

/* The edit draft, seeded VERBATIM from the persisted row (owner 2026-09-12: 我按
   edit 时默认会已输入的资料，我只会 edit 我想要 edit 的东西; docs/bugs/0838) —
   every field as stored, the method by its own value (an installment row opens
   as Installment with its bank and plan), nothing derived, so a save that
   touches one field sends the rest back unchanged. */
export const editDraftOf = (p: SoPayment, planLabel: (months: number | null) => string): PaymentDraft => ({
  uid: Math.random().toString(36).slice(2, 10),
  paidAt: (p.paid_at ?? '').slice(0, 10) || todayMyt(),
  methodLabel: apiToValue(p),
  merchantProvider: p.merchant_provider ?? '',
  installmentMonthsLabel:
    (p.method === 'merchant' || p.method === 'installment')
      ? planLabel(p.installment_months) : '',
  onlineType: p.online_type ?? '',
  convertedFromDocNo: p.converted_from_so_doc_no ?? '',
  amountSen: p.amount_sen,
  accountSheet: p.account_sheet ?? '',
  approvalCode: p.approval_code ?? '',
  collectedBy: p.collected_by ?? '',
  slipUploadSessionId: null,
  editingPersistedId: p.id,
});

const methodPillStyle = (m: PaymentMethod): CSSProperties => {
  const bg =
    m === 'merchant'    ? 'rgba(232, 107, 58, 0.12)' :
    m === 'transfer'    ? 'rgba(47, 93, 79, 0.12)'   :
    m === 'installment' ? 'rgba(34, 31, 32, 0.08)'   :
    m === 'converted'   ? 'rgba(99, 91, 255, 0.12)'  :
                          'rgba(0, 0, 0, 0.06)';
  const fg =
    m === 'merchant'    ? 'var(--c-burnt)' :
    m === 'transfer'    ? 'var(--c-secondary-a, #2F5D4F)' :
    m === 'installment' ? 'var(--c-ink)' :
    m === 'converted'   ? 'var(--c-ink)' :
                          'var(--fg-muted)';
  return {
    display: 'inline-block',
    fontFamily: 'var(--font-sans)',
    fontSize: 'var(--fs-11)',
    fontWeight: 600,
    padding: '1px 8px',
    borderRadius: 'var(--radius-pill)',
    background: bg,
    color: fg,
    letterSpacing: '0.02em',
  };
};


/** What a page-driven commit did, per row. `blocked` names the rows that could
 *  not be sent at all (no amount, missing sub-field) — RETURNED rather than
 *  skipped, because skipping in silence is the defect this exists to fix. */
export type PaymentCommitResult = { committed: number; failed: number; blocked: string[] };

export type PaymentDraft = {
  uid:                      string;
  paidAt:                   string;
  methodLabel:              PaymentMethodLabel;
  merchantProvider:         string;
  installmentMonthsLabel:   string;
  onlineType:               string;
  /* Money moved from a cancelled order (docs/bugs/0931): the order it comes
     from — the L2 pick under "Convert from another SO". */
  convertedFromDocNo?:      string;
  amountSen:              number;
  accountSheet:             string;
  approvalCode:             string;
  collectedBy:              string;
  slipUploadSessionId:      string | null;
  receiptImageKey?:         string;
  /* Same-day EDIT (owner 2026-07-13) — when set, this draft is an in-place edit
     of the persisted payment with this id; commit PATCHes that row instead of
     POSTing a new one, and the persisted row is hidden while the draft edits it.
     Undefined for a normal new-payment draft. SAVED mode only. */
  editingPersistedId?:      string;
  idempotencyKey?:          string;
};

const EMPTY_PAYMENT_DRAFTS: PaymentDraft[] = [];

export const newPaymentDraft = (defaultStaffId = ''): PaymentDraft => ({
  uid: Math.random().toString(36).slice(2, 10),
  idempotencyKey: newIdempotencyKey(),
  paidAt: todayMyt(),
  methodLabel: 'Cash',
  merchantProvider:       '',
  installmentMonthsLabel: '',
  onlineType:             '',
  convertedFromDocNo:     '',
  amountSen: 0,
  accountSheet: '',
  approvalCode: '',
  collectedBy: defaultStaffId,
  slipUploadSessionId: null,
});

/** The rows the cancelled order's Convert button hands the New SO page
    (`?convert=SO-a:sen,SO-b:sen`; docs/bugs/0931): one converted draft per
    pick, the amount as ticked, the day and collector left to the server (it
    takes the cancelled order's first payment's). */
export const convertDraftsFrom = (param: string | null | undefined, defaultStaffId = ''): PaymentDraft[] =>
  convertPicksFrom(param).map((p) => ({ ...newPaymentDraft(defaultStaffId), methodLabel: CONVERT_LABEL, convertedFromDocNo: p.docNo, amountSen: p.amountSen }));

export const parseInstallmentMonths = (label: string): number | null => {
  if (!label || label === 'One-off' || label === ONE_SHOT_PLAN) return null;
  const m = /^(\d+)\s*month/i.exec(label.trim());
  return m ? Number(m[1]) : null;
};

export const missingMethodSubField = (
  d: Pick<PaymentDraft, 'methodLabel' | 'merchantProvider' | 'installmentMonthsLabel' | 'onlineType' | 'convertedFromDocNo'>,
): string | null => {
  if (d.methodLabel === CONVERT_LABEL) return d.convertedFromDocNo ? null : 'order the money comes from';
  if (d.methodLabel === 'Merchant') {
    if (!d.merchantProvider) return 'Bank';
    if (!d.installmentMonthsLabel) return 'Plan';
    return null;
  }
  if (d.methodLabel === 'Online') {
    if (!d.onlineType) return 'Sub-Type';
    return null;
  }
  return null;
};

export const slipDateProblem = (
  d: Pick<PaymentDraft, 'paidAt' | 'methodLabel'>,
  today: string,
  mayBackdate: boolean,
): string | null => {
  if (mayBackdate || d.methodLabel === CONVERT_LABEL) return null;
  const verdict = checkPaymentSlipDate(d.paidAt, today);
  return verdict.ok ? null : verdict.reason;
};

export const draftMethodFields = (
  method: PaymentMethod,
  d: Pick<PaymentDraft, 'merchantProvider' | 'installmentMonthsLabel' | 'onlineType' | 'convertedFromDocNo'>,
): Record<string, unknown> => {
  if (method === CONVERTED_METHOD) return { convertedFromDocNo: d.convertedFromDocNo || null };
  if (method === 'merchant') {
    return {
      merchantProvider:  d.merchantProvider || null,
      installmentMonths: parseInstallmentMonths(d.installmentMonthsLabel),
    };
  }
  if (method === 'installment') {
    // Owner 2026-07-19 ("Installment 要能选银行的") — Installment now also carries
    // the bank: different banks charge different EPP fees, so the bank is needed
    // to compute installment cost. Backend already treats installment as
    // merchant-like (persists merchant_provider); send it here too.
    return {
      merchantProvider:  d.merchantProvider || null,
      installmentMonths: parseInstallmentMonths(d.installmentMonthsLabel),
    };
  }
  if (method === 'transfer') {
    return { onlineType: d.onlineType || null };
  }
  return {};
};


type SavedModeProps = {
  docNo: string;
  grandTotalSen: number;
  currency?: string;
  locked?: boolean;
  /** A CANCELLED order (owner 2026-09-29). The card stays shut — no Add, no
   *  Edit, no proof — but Finance (the correction right) gets a trash on each
   *  row, to remove money that never came in here (one swipe keyed on two
   *  orders). The reason is always asked; the server holds the same rule and
   *  reverses the entry on its own day, not today. */
  cancelledRemoval?: boolean;
  /** Owner 2026-07-13 (no-naked-payment-edits) — set when the parent SO is a
   *  DRAFT. A draft's payments are never locked by the same-day rule, so the
   *  per-row Edit (pencil) shows on EVERY persisted row (not just today's).
   *  Independent of `locked`, which the DRAFT caller already leaves false. */
  draftUnlocked?: boolean;
  slip?: { slipKey: string | null; fetcher: (id: string) => Promise<SlipUrlResponse> };
  collectedByAllowedIds?: Set<string> | null;
  /** Owner 2026-07-13 — page-supplied default Collected By (scm.staff id) for
   *  NEW payment rows. On Houzs the vendored auth bridge has no staff id
   *  (auth.staff.id === null), so the page resolves the logged-in user's staff
   *  row by email and passes it here. Falls back to the auth bridge when unset
   *  (HOOKKA / 2990, where the bridge does carry the id). '' / null = leave "—". */
  defaultCollectedBy?: string | null;
  initialDrafts?: PaymentDraft[];
  onDraftCommitted?: (draft: PaymentDraft) => void;
  onDraftDiscarded?: (draft: PaymentDraft) => void;
  /* Hands the page a way to BOOK the typed rows as part of its own Save. Called
     with the function on mount and with null on unmount; the page keeps it in a
     ref. Without this the page Save saved the document and silently left the
     money rows behind (owner 2026-08-31). Must be a stable reference. */
  onRegisterCommitAll?: (commit: (() => Promise<PaymentCommitResult>) | null) => void;
  /** How many rows are typed but NOT yet booked (owner 2026-08-07). The drafts
   *  live inside this component in SAVED mode, so the page cannot see them —
   *  and the page owns the exits (its back button, the payments Edit toggle)
   *  that would silently discard them. Must be a STABLE reference (a useState
   *  setter, or useCallback) — it is an effect dependency. */
  onUnsavedChange?: (count: number) => void;
  /** Owner 2026-08-07 — control rendered on the RIGHT of the card header (the
   *  SO detail puts its payments-only Edit toggle there, mirroring mobile's
   *  in-card toggle). The card header lives in here, not in the caller, so a
   *  page that needs a control beside "Payments" has to hand it in. */
  headerAction?: ReactNode;
  receiptFor?: ReceiptSource;
};

type SavedPaymentsRead = { data: unknown; isError: boolean; refetch: () => unknown };

type DraftModeProps = {
  docNo: null;
  payments: PaymentDraft[];
  savedPaymentsRead?: SavedPaymentsRead;
  onChange: (next: PaymentDraft[]) => void;
  grandTotalSen: number;
  currency?: string;
  locked?: boolean;
  draftUnlocked?: boolean;
  slipUpload?: boolean;
  collectedByAllowedIds?: Set<string> | null;
  defaultCollectedBy?: string | null;
  headerAction?: ReactNode;
  onUnsavedChange?: (count: number) => void;
  receiptFor?: ReceiptSource;
  /** The cancelled orders a draft row may draw on (docs/bugs/0931) — the New SO
   *  page reads them by the customer's phone, having no order yet. Absent or
   *  empty, the "Convert from another SO" method is not offered. */
  convertSources?: ConvertSource[];
};

type ReceiptSource = { source: 'SOPAY' | 'SIPAY'; persistedIds?: ReadonlySet<string> };

export type PaymentsTableProps = SavedModeProps | DraftModeProps;

const PaymentSlipThumb = ({ docNo, payment, orderSlipUrl, orderSlipType }: {
  docNo: string;
  payment: SoPayment;
  orderSlipUrl: string | null;
  orderSlipType: string;
}) => {
  const perRowQ = useQuery({
    queryKey: ['payment-slip', payment.id],
    enabled: Boolean(payment.slip_key),
    staleTime: 4 * 60 * 1000,
    queryFn: () => fetchPaymentSlipUrl(docNo, payment.id),
  });
  const url = payment.slip_key ? (perRowQ.data?.url ?? null) : orderSlipUrl;
  const contentType = payment.slip_key ? (perRowQ.data?.contentType ?? 'image/jpeg') : orderSlipType;
  if (!url) return <span className={detailStyles.muted}>—</span>;
  if (contentType.startsWith('image/')) {
    /* Owner 2026-07-19 — the slip was a 34x34 crop, which is not enough pixels
       to read an amount or a reference number off a bank slip; the column
       existed but was decorative. 72px square with object-fit:contain (not
       cover) so the whole slip is visible rather than a centre crop of it —
       a cropped slip loses exactly the edges where the reference number sits.
       Click still opens the full-size image, as it always did. */
    return (
      <a href={url} target="_blank" rel="noreferrer" title="Open payment slip full size">
        <img
          src={url}
          alt="Slip"
          style={{
            width: 72, height: 72, objectFit: 'contain',
            borderRadius: 4, border: '1px solid var(--line)', display: 'block',
            background: 'var(--bg-subtle, var(--hz-c-surface))',
          }}
        />
      </a>
    );
  }
  return <a href={url} target="_blank" rel="noreferrer" style={{ fontSize: 'var(--fs-11)', color: 'var(--c-burnt)' }}>PDF</a>;
};


const PaymentsTableInner = (props: PaymentsTableProps) => {
  const notify = useNotify();
  const askConfirm = useConfirm();
  const currency = props.currency ?? 'MYR';
  const grandTotal = props.grandTotalSen ?? 0;
  const locked = props.locked ?? false;
  /* Owner 2026-07-13 — DRAFT SO: lift the per-row same-day EDIT lock so every
     persisted payment on an unconfirmed order can still be corrected. */
  const draftUnlocked = props.draftUnlocked ?? false;
  /* Owner + management 2026-09-10 — FINANCE may correct a payment after the
     day it was keyed. Showing the control is the courtesy; the endpoint still
     decides, and it refuses a payment that has already been RECONCILED — a
     fact only the server can read, so this side never claims to know it. */
  const { can, user: houzsUser } = useHouzsAuth();
  const mayAmend = can('scm.so_payment.amend');
  /* Owner 2026-09-23 — a slip may not be dated more than 14 days back. The
     exception is a permission, read here the same way the server reads it
     (flat key or the wildcard), so the field and the endpoint agree. */
  const mayBackdateSlip = can('scm.payment.backdate');
  const slipWindow = paymentSlipDateWindow(todayMyt());
  /* A correction on the amend right owes a reason, asked BEFORE the write and
     required (owner 2026-09-10: 靠权限改的来决定). A same-day fix asks nothing —
     unless the caller's ROLE holds the right LITERALLY (owner 2026-09-14,
     docs/bugs/0888): then every payment action asks — add, edit, delete, the
     proof — same day or not, and lands on Accounting › Corrections. The server
     reads the key the same way (holdsHouzsPermLiterally) and refuses without.
     The wording of every ask lives in lib/payment-reason, shared with mobile. */
  const reasonOnEvery = owesPaymentReason(houzsUser);
  const askReason = usePrompt();
  /* Too old for the window, and not a backdater: the row can still go to an
     admin as a request (owner 2026-09-30). Only a NEW row — an edit of a booked
     payment keeps its refusal. */
  const raiseBackdate = useRaiseBackdateRequest();
  const rowLock = useKeyedSubmitLock();
  const needsRequest = (d: PaymentDraft): boolean =>
    !d.editingPersistedId && d.methodLabel !== CONVERT_LABEL && slipDateNeedsRequest(d.paidAt, todayMyt(), mayBackdateSlip);

  const receiptFor = props.receiptFor;
  const [receiptBusy, setReceiptBusy] = useState<string | null>(null);
  const printReceipt = async (paymentId: string) => {
    if (!receiptFor) return;
    setReceiptBusy(paymentId);
    try {
      const res = await authedFetch<{ receipt: ReceiptPdfData }>('/accounting/receipts/ensure', {
        method: 'POST', body: JSON.stringify({ source: receiptFor.source, paymentId }),
      });
      await generateReceiptPdf(res.receipt, { action: 'print' });
    } catch (e) {
      void notify({
        title: 'Receipt not printed',
        body: e instanceof Error ? e.message : 'Something went wrong.',
        tone: 'error',
      });
    } finally {
      setReceiptBusy(null);
    }
  };

  const staffQ = useStaff();
  const staff  = staffQ.data ?? [];
  const pickableStaff = usePickableStaff().data ?? [];
  const auth   = useAuth();

  const methodOptsQ      = useSoDropdownOptions('payment_method');
  const methodOpts       = optionsOrFallback('payment_method', methodOptsQ.data);
  /* Money moved from a cancelled order (docs/bugs/0931): a saved order asks the
     server for its customer's cancelled orders with money; the New SO page
     hands them in. */
  const convertSourcesQ  = useConvertSources(props.docNo);
  const listedSources: ConvertSource[] = props.docNo ? (convertSourcesQ.data?.sources ?? []) : ((props as DraftModeProps).convertSources ?? []);
  /* Another order by number — any customer's (owner 2026-09-16: 可能多张、不同顾客). */
  const morePicker = useAddedConvertSources(listedSources);
  const convertSources = morePicker.sources;
  const merchantOptsQ    = useSoDropdownOptions('payment_merchant');
  const merchantOpts     = optionsOrFallback('payment_merchant', merchantOptsQ.data);
  const onlineOptsQ      = useSoDropdownOptions('online_type');
  const onlineOpts       = optionsOrFallback('online_type', onlineOptsQ.data);
  const installmentOptsQ = useSoDropdownOptions('installment_plan');
  const installmentOpts  = optionsOrFallback('installment_plan', installmentOptsQ.data);

  const isSaved = props.docNo !== null;
  const removalOnly = isSaved && ((props as SavedModeProps).cancelledRemoval ?? false) && mayAmend;
  const paymentsQ     = useSalesOrderPayments(isSaved ? props.docNo : null);
  const addPayment    = useAddSalesOrderPayment();
  const editPayment   = useEditSalesOrderPayment();
  const attachSlip    = useAttachSalesOrderPaymentSlip();
  const deletePayment = useDeleteSalesOrderPayment();

  /* Attach / replace the proof on a PERSISTED row (owner 2026-08-07). Separate
     endpoint from the payment PATCH, because PATCH is same-day-locked and this
     is not — see the route comment. Replacing an existing slip asks first: the
     old proof is not recoverable from the UI afterwards. */
  const attachSlipToPayment = async (p: SoPayment, uploadSessionId: string) => {
    if (!isSaved) return;
    if (p.slip_key && !(await askConfirm({
      title: 'Replace the proof on this payment?',
      body: 'The slip currently attached to this payment will be swapped for the one you just uploaded. The change is recorded in the order history.',
      confirmLabel: 'Replace',
    }))) return;
    /* A role holding the right says why (docs/bugs/0888) — before the write,
       and a dismissed ask abandons it. */
    const reason = reasonOnEvery ? await askReason(paymentReasonAsk(p.slip_key ? 'proof-replace' : 'proof', 'holder')) : '';
    if (reason === null) return;
    attachSlip.mutate(
      { docNo: (props as SavedModeProps).docNo, id: p.id, uploadSessionId, ...(reason ? { reason } : {}) },
      {
        onError: (e) => {
          // eslint-disable-next-line no-console
          console.error('[payment] slip attach failed:', e);
          notify({
            title: 'Failed to attach the proof',
            body: e instanceof Error ? e.message : 'Something went wrong.',
            tone: 'error',
          });
        },
      },
    );
  };

  const [savedDraftState, setSavedDraftState] = useState<{ docNo: string | null; drafts: PaymentDraft[] }>({ docNo: null, drafts: [] });
  const savedDocNo = isSaved ? props.docNo : null;
  const initialDrafts = isSaved ? ((props as SavedModeProps).initialDrafts ?? EMPTY_PAYMENT_DRAFTS) : EMPTY_PAYMENT_DRAFTS;
  const discardedKeys = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!isSaved || !savedDocNo) return;
    setSavedDraftState((current) => {
      const base = current.docNo === savedDocNo ? current.drafts : [];
      const keys = new Set(base.map((draft) => draft.idempotencyKey).filter(Boolean));
      const incoming = initialDrafts.filter(
        (draft) => draft.idempotencyKey && !keys.has(draft.idempotencyKey) && !discardedKeys.current.has(draft.idempotencyKey),
      );
      return { docNo: savedDocNo, drafts: incoming.length > 0 ? [...base, ...incoming] : base };
    });
  }, [isSaved, initialDrafts, savedDocNo]);
  const savedDrafts = savedDraftState.docNo === savedDocNo ? savedDraftState.drafts : EMPTY_PAYMENT_DRAFTS;

  const setSavedDrafts = (updater: PaymentDraft[] | ((current: PaymentDraft[]) => PaymentDraft[])) => {
    if (!savedDocNo) return;
    setSavedDraftState((current) => {
      const base = current.docNo === savedDocNo ? current.drafts : [];
      return { docNo: savedDocNo, drafts: typeof updater === 'function' ? updater(base) : updater };
    });
  };

  const persistedPayments: SoPayment[] = isSaved ? (paymentsQ.data ?? []) : [];
  const savedRead: SavedPaymentsRead | undefined = isSaved ? paymentsQ : (props as DraftModeProps).savedPaymentsRead;
  const savedUnknown = savedRead != null && savedRead.data === undefined;
  const savedFailed = savedUnknown && savedRead.isError;
  const drafts: PaymentDraft[] = isSaved ? savedDrafts : (props as DraftModeProps).payments;

  const draftsRef = useRef<PaymentDraft[]>(drafts);
  draftsRef.current = drafts;

  /* Default Collected By → current logged-in staff. Nick 2026-07-09:
     "Collect By needs default user" — the row was landing empty when
     auth.staff resolved AFTER the staff dropdown, since the previous
     check filtered the id out when it wasn't found in the active list
     yet. Relax to: always return auth.staff?.id when auth has it,
     regardless of whether staff has loaded. If the id turns out to
     match no active staff, the dropdown falls through to '—' at render
     time — but the common case (owner / staff clicking Add Payment on
     their own account) now defaults reliably.
     Existing persisted payments still show their stored `collected_by`
     name — this default only seeds NEW draft rows.

     Owner 2026-07-13 — prefer the page-supplied `defaultCollectedBy` when
     given: on Houzs the auth bridge's staff id is null, so the page resolves
     the logged-in user's scm.staff row by email and passes it here. Fall back
     to the bridge id (HOOKKA / 2990, where it's populated) when the prop is
     unset. */
  const defaultStaffId = (props.defaultCollectedBy || '') || (auth.staff?.id ?? '');

  const addDraft = () => {
    const paidNow =
      persistedPayments.reduce((s, p) => s + (p.amount_sen || 0), 0) +
      drafts.reduce((s, dr) => s + (dr.amountSen || 0), 0);
    /* This floor STAYS, unlike the displayed balance below (owner 2026-08-16).
       It seeds an INPUT, and the amount a cashier is about to collect is never
       negative — an already-over-collected order defaults the next row to 0,
       not to minus the credit. `amountSen` is `.nonnegative()` server-side. */
    const outstanding = savedUnknown ? 0 : Math.max(0, grandTotal - paidNow);
    const d = { ...newPaymentDraft(defaultStaffId), amountSen: outstanding };
    if (isSaved) {
      setSavedDrafts((prev) => [...prev, d]);
    } else {
      (props as DraftModeProps).onChange([...(props as DraftModeProps).payments, d]);
    }
  };

  const patchDraft = (uid: string, patch: Partial<PaymentDraft>) => {
    if (isSaved) {
      setSavedDrafts((prev) => prev.map((d) => d.uid === uid ? { ...d, ...patch } : d));
    } else {
      const cur = (props as DraftModeProps).payments;
      (props as DraftModeProps).onChange(
        cur.map((d) => d.uid === uid ? { ...d, ...patch } : d),
      );
    }
  };

  const removeDraft = (uid: string) => {
    if (isSaved) {
      setSavedDrafts((prev) => prev.filter((d) => d.uid !== uid));
    } else {
      const cur = (props as DraftModeProps).payments;
      (props as DraftModeProps).onChange(cur.filter((d) => d.uid !== uid));
    }
  };

  const scanReceiptIntoRow = async (uid: string, file: File): Promise<void> => {
    let rec;
    try {
      rec = await scanPaymentReceipt(file);
    } catch {
      void notify({ title: 'Could not read receipt', body: 'Fill the payment fields manually.', tone: 'info' });
      return;
    }
    const row = draftsRef.current.find((d) => d.uid === uid);
    if (!row) return;

    const rawMethod = rec.paymentMethodMatch?.value ?? '';
    const method = rawMethod === 'Installment' ? 'Merchant' : rawMethod;
    const patch: Partial<PaymentDraft> = {};
    if (method && (row.methodLabel === '' || row.methodLabel === 'Cash')) {
      patch.methodLabel = method;
    }
    const effectiveMethod = patch.methodLabel ?? row.methodLabel;
    if (effectiveMethod === 'Merchant') {
      if (rec.bankMatch?.value && !row.merchantProvider) {
        patch.merchantProvider = rec.bankMatch.value;
      }
      if (!row.installmentMonthsLabel) {
        patch.installmentMonthsLabel = rec.installmentPlanMatch?.value || ONE_SHOT_PLAN;
      }
    }
    if (effectiveMethod === 'Online' && rec.onlineTypeMatch?.value && !row.onlineType) {
      patch.onlineType = rec.onlineTypeMatch.value;
    }
    if (rec.approvalCode && !row.approvalCode) {
      patch.approvalCode = rec.approvalCode;
    }
    if (rec.amountRm != null && rec.amountRm > 0 && row.amountSen <= 0) {
      patch.amountSen = Math.round(rec.amountRm * 100);
    }
    if (rec.paidAt && (row.paidAt === '' || row.paidAt === todayMyt())) {
      patch.paidAt = rec.paidAt;
    }

    if (Object.keys(patch).length > 0) patchDraft(uid, patch);
  };

  /* Same-day EDIT + DELETE window (owner 2026-07-13, extended to DELETE
     2026-07-19). A persisted payment created on the current MY calendar day may
     be corrected or removed; after MYT midnight it locks.

     `isCreatedTodayMyt` is imported from vendor/scm/lib/dates rather than
     re-declared here — this file carried a byte-identical private copy, which
     is exactly how the delete path came to diverge from the edit path in the
     first place.

     `rowMutable` routes the decision through the SHARED policy predicate that
     the server also uses (so-field-policy.paymentRowMutable), so the button and
     the endpoint cannot disagree about whether the window is open. */
  const rowMutable = (createdAt: string | null | undefined): boolean => {
    if (!createdAt) return false;
    const t = new Date(createdAt).getTime();
    if (Number.isNaN(t)) return false;
    const day = mytDayOf(createdAt);
    if (day === null) return false;
    return paymentRowMutable(day, todayMyt(), draftUnlocked, { mayAmend }).mutable;
  };
  const rowVia = (createdAt: string | null | undefined): PaymentChangeVia => {
    if (!createdAt) return null;
    const day = mytDayOf(createdAt);
    if (day === null) return null;
    return paymentRowMutable(day, todayMyt(), draftUnlocked, { mayAmend }).via;
  };

  const installmentLabelForMonths = (months: number | null): string => {
    if (!months) return ONE_SHOT_PLAN;
    return installmentOpts.find((o) => parseInstallmentMonths(o.value) === months)?.value
      ?? `${months} months`;
  };

  const isEditingPersisted = (id: string): boolean =>
    savedDrafts.some((d) => d.editingPersistedId === id);

  const beginEditPersisted = (p: SoPayment) => {
    if (!isSaved || isEditingPersisted(p.id)) return;
    setSavedDrafts((prev) => [...prev, editDraftOf(p, installmentLabelForMonths)]);
  };

  const commitEdit = async (d: PaymentDraft) => {
    if (!isSaved || !d.editingPersistedId) return;
    const persisted = persistedPayments.find((p) => p.id === d.editingPersistedId);
    if (!persisted) return;
    let method: PaymentMethod;
    try { ({ method } = labelToApi(d.methodLabel)); }
    catch (e) { void notify({ title: 'Payment method not recognised', body: e instanceof Error ? e.message : String(e), tone: 'error' }); return; }
    const body = {
      docNo:        (props as SavedModeProps).docNo,
      id:           d.editingPersistedId,
      version:      persisted.version,
      paidAt:       d.paidAt,
      method,
      amountSen:  d.amountSen,
      accountSheet: d.accountSheet || null,
      approvalCode: d.approvalCode || null,
      collectedBy:  d.collectedBy  || null,
      ...draftMethodFields(method, d),
    };
    const why = reasonWhyFor(rowVia(persisted.created_at), reasonOnEvery);
    const reason = why ? await askReason(paymentReasonAsk('edit', why)) : '';
    if (reason === null) return;
    editPayment.mutate({ ...body, ...(reason ? { reason } : {}) }, {
      onSuccess: () => removeDraft(d.uid),
      onError: (e) => {
        // eslint-disable-next-line no-console
        console.error('[payment] edit failed:', e);
        notify({ title: 'Failed to save changes', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
      },
    });
  };

  const commitDraftOnce = async (d: PaymentDraft) => {
    if (!isSaved) return;
    if (d.amountSen <= 0) return;
    /* Same-day EDIT (owner 2026-07-13): an edit draft carries its persisted row's id, so it PATCHes. */
    if (d.editingPersistedId) { void commitEdit(d); return; }
    const missing = missingMethodSubField(d);
    if (missing) {
      void notify({
        title: `Pick the ${missing} for this ${d.methodLabel} payment.`,
        tone: 'error',
      });
      return;
    }
    /* The proof (owner 2026-10-13), before the window: a late slip needs its photo before it goes to an admin. */
    const noSlip = slipMissingProblem(d);
    if (noSlip) { void notify({ title: 'Attach the slip first', body: noSlip, tone: 'error' }); return; }
    /* Slip-date window (owner 2026-09-23). The field is already bounded, but a
       row seeded from a scanned receipt carries the receipt's own date and a
       stale draft can outlive the window while the page sits open. */
    if (needsRequest(d)) { void requestDraft(d); return; }
    const outOfWindow = slipDateProblem(d, todayMyt(), mayBackdateSlip);
    if (outOfWindow) {
      void notify({ title: 'Check the slip date', body: outOfWindow, tone: 'error' });
      return;
    }
    let method: PaymentMethod;
    try { ({ method } = labelToApi(d.methodLabel)); }
    catch (e) { void notify({ title: 'Payment method not recognised', body: e instanceof Error ? e.message : String(e), tone: 'error' }); return; }
    const body: Record<string, unknown> = {
      docNo:           (props as SavedModeProps).docNo,
      paidAt:          d.paidAt,
      method,
      amountSen:     d.amountSen,
      accountSheet:    d.accountSheet || null,
      approvalCode:    d.approvalCode || null,
      collectedBy:     d.collectedBy  || null,
      uploadSessionId: d.slipUploadSessionId,
      idempotencyKey:  d.idempotencyKey,
      ...draftMethodFields(method, d),
    };
    /* A ROLE holding the correction right says why it records money, too
       (docs/bugs/0888) — asked before the write, abandoned when dismissed. */
    const reason = reasonOnEvery ? await askReason(paymentReasonAsk('add', 'holder')) : '';
    if (reason === null) return;
    if (reason) body.reason = reason;
    await settleMutation(addPayment.mutate, body as { docNo: string } & Record<string, unknown>, {
      onSuccess: () => {
        removeDraft(d.uid);
        (props as SavedModeProps).onDraftCommitted?.(d);
      },
      onError: (e) => {
        // eslint-disable-next-line no-console
        console.error('[payment] add failed:', e);
        notify({ title: 'Failed to save payment', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
      },
    });
  };
  const commitDraft = (d: PaymentDraft) => rowLock.run(d.uid, () => commitDraftOnce(d));

  /* Send a too-old row to an admin instead of booking it (owner 2026-09-30).
     Same body the payments route takes, plus the reason; the row leaves the
     table and reappears under the requests card until an admin decides. */
  const requestDraft = async (d: PaymentDraft) => {
    if (!isSaved || d.amountSen <= 0) return;
    const missing = missingMethodSubField(d);
    if (missing) { void notify({ title: `Pick the ${missing} for this ${d.methodLabel} payment.`, tone: 'error' }); return; }
    let method: PaymentMethod;
    try { ({ method } = labelToApi(d.methodLabel)); }
    catch (e) { void notify({ title: 'Payment method not recognised', body: e instanceof Error ? e.message : String(e), tone: 'error' }); return; }
    const reason = await askReason(BACKDATE_REASON_ASK);
    if (!reason) return;
    try {
      await raiseBackdate.mutateAsync({
        docNo:           (props as SavedModeProps).docNo,
        reason,
        paidAt:          d.paidAt,
        method,
        amountSen:       d.amountSen,
        accountSheet:    d.accountSheet || null,
        approvalCode:    d.approvalCode || null,
        collectedBy:     d.collectedBy || null,
        uploadSessionId: d.slipUploadSessionId,
        ...draftMethodFields(method, d),
      });
      removeDraft(d.uid);
    } catch (e) {
      void notify({ title: 'Request not sent', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
    }
  };

  /* THE PAGE'S SAVE COMMITS THESE ROWS TOO (owner 2026-08-31).
   *
   * A typed payment row used to be booked ONLY by its own Save button. The page
   * Save saved the document and left the row where it was — and the one warning
   * that exists (`onUnsavedChange` -> the page's guard) is wired to the payments
   * card's Done and to the page's BACK button, not to Save. So the operator
   * pressed Save, the order saved, and the money row was silently dropped:
   * 「我明明有 update 到 payment，可是为什么 payment 那边没有 save 成功呢」. On
   * HC-SO-013393 the audit log held zero payment actions of any kind.
   *
   * AWAITABLE, and reports per row, because the page has to know whether to stay
   * put. A row that cannot be committed (no amount, missing sub-field) is
   * RETURNED as blocked rather than skipped — silently skipping is the bug.
   * Each row keeps its own idempotency key, so a retry de-dupes against the
   * first attempt instead of booking the money twice. */
  const commitAllDrafts = useCallback(async (): Promise<PaymentCommitResult> => {
    if (!isSaved) return { committed: 0, failed: 0, blocked: [] };
    const pending = draftsRef.current.filter((d) => !d.editingPersistedId);
    const blocked: string[] = [];
    let committed = 0;
    let failed = 0;
    for (const d of pending) {
      if (d.amountSen <= 0) { blocked.push(`${d.methodLabel}: no amount`); continue; }
      const missing = missingMethodSubField(d);
      if (missing) { blocked.push(`${d.methodLabel}: pick the ${missing}`); continue; }
      const noSlip = slipMissingProblem(d);
      if (noSlip) { blocked.push(`${d.methodLabel}: ${noSlip}`); continue; }
      const outOfWindow = slipDateProblem(d, todayMyt(), mayBackdateSlip);
      if (outOfWindow) { blocked.push(`${d.methodLabel}: ${needsRequest(d) ? REQUEST_HINT : outOfWindow}`); continue; }
      let method: PaymentMethod;
      try { ({ method } = labelToApi(d.methodLabel)); }
      catch (e) { blocked.push(`${d.methodLabel}: ${e instanceof Error ? e.message : 'payment method not recognised'}`); continue; }
      let reason = '';
      if (reasonOnEvery) {
        const answer = await askReason(paymentReasonAsk('add', 'holder'));
        if (answer === null) { blocked.push(`${d.methodLabel}: no reason given`); continue; }
        reason = answer;
      }
      try {
        const posted = await rowLock.run(d.uid, () => addPayment.mutateAsync({
          docNo:           (props as SavedModeProps).docNo,
          ...(reason ? { reason } : {}),
          paidAt:          d.paidAt,
          method,
          amountSen:       d.amountSen,
          accountSheet:    d.accountSheet || null,
          approvalCode:    d.approvalCode || null,
          collectedBy:     d.collectedBy || null,
          uploadSessionId: d.slipUploadSessionId,
          idempotencyKey:  d.idempotencyKey,
          ...draftMethodFields(method, d),
        } as { docNo: string } & Record<string, unknown>));
        if (posted === undefined) continue;
        removeDraft(d.uid);
        (props as SavedModeProps).onDraftCommitted?.(d);
        committed += 1;
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error('[payment] add failed during page save:', e);
        failed += 1;
      }
    }
    return { committed, failed, blocked };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- props is read at call time by design
  }, [isSaved, addPayment, removeDraft, reasonOnEvery, askReason]);

  const paidSen = isSaved
    ? persistedPayments.reduce((sum, p) => sum + (p.amount_sen || 0), 0)
    : drafts.reduce((sum, d) => sum + (d.amountSen || 0), 0);
  /* SIGNED (owner 2026-08-16) — over-collection is allowed, and a negative
     balance is the whole point: it is what tells the operator he is holding
     RM 250 of the customer's money. The old Math.max(0, …) floor is what made
     an over-payment look like a settled order, so the only way to make the
     screen agree with the cash was to go back and re-price a LINE.

     Floored still when there is no total to measure against — a zero grand
     total is an unsaved / not-yet-recomputed order, not a fully-credited one.
     Same rule as soBalanceSen on the server. */
  const balanceSen = grandTotal > 0 ? grandTotal - paidSen : 0;
  const overCollected = balanceSen < 0;

  const staffNameById = (id: string | null): string | null => {
    if (!id) return null;
    return staff.find((s) => s.id === id)?.name ?? null;
  };

  const methodDisplay = (p: SoPayment): string => {
    if (isMirror(p)) return p.refund_pv_id ? 'Refund' : 'Moved out';
    const value = apiToValue(p);
    return methodOpts.find((m) => m.value === value)?.label
      ?? PAYMENT_METHOD_DEFAULT_LABELS[p.method as PaymentMethodCode]
      ?? value;
  };

  const takeSourceInto = (uid: string, amountSen: number, src: ConvertSource): void => {
    patchDraft(uid, { convertedFromDocNo: src.docNo, ...(amountSen <= 0 ? { amountSen: src.movableSen } : {}) });
  };
  const addSourceTo = async (uid: string, amountSen: number): Promise<void> => {
    const src = await morePicker.add();
    if (src) takeSourceInto(uid, amountSen, src);
  };

  const totalRowCount = persistedPayments.length + drafts.length;

  const slipProp = isSaved ? (props as SavedModeProps).slip : undefined;
  const showSlip = Boolean(slipProp) || persistedPayments.some((p) => p.slip_key);
  const [slipUrl, setSlipUrl] = useState<string | null>(null);
  const [slipType, setSlipType] = useState<string>('image/jpeg');
  useEffect(() => {
    if (!isSaved || !slipProp?.slipKey) { setSlipUrl(null); return; }
    let cancelled = false;
    (async () => {
      try {
        const r = await slipProp.fetcher((props as SavedModeProps).docNo);
        if (!cancelled) { setSlipUrl(r.url); setSlipType(r.contentType); }
      } catch { if (!cancelled) setSlipUrl(null); }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSaved, slipProp?.slipKey]);

  /* 8-column override when the Slip column is shown (SO detail).
     ALL FIXED, NO fr (owner 2026-07-18: "整齐一点"). Every prior attempt kept
     one flexible track so the table would "fill" the card, and every attempt
     read crooked because a flexible track has no honest width:
       - Collected By was minmax(140px, 1fr): on a WIDE desktop body it
         ballooned to absorb all the leftover width, leaving the other columns
         cramped-left with a gap punched down the middle of the row;
       - the min-width that guarded it (844) then forced a horizontal scrollbar
         the moment the body was narrower than that.
     There is no width worth stretching to fill: the payments table is a small
     fixed set of columns. Pinning EVERY track to the width that fits its own
     header on one line makes the grid a tidy, predictable 844px block that
     left-aligns in its card — the leftover space sits as trailing air to the
     RIGHT of the whole table, never as holes between columns, and nothing
     balloons on a wide screen. Track widths are each sized to their header
     (Amount 116 holds "Amount (MYR)"; Account Sheet / Approval Code / Collected
     By at 140 each hold their labels — headerCell is white-space:nowrap so a
     track can only be too narrow, never wrap). Track sum:
       112 + 116 + 116 + 140 + 140 + 52 + 140 + 28 = 844 px,
     which fits inside a typical ~960-1000px SCM detail body with no scroll. The
     844 min-width is kept as the narrow/drawer-open safety net: below 844 the
     .gridScroll wrapper scrolls the block horizontally instead of clipping the
     Slip cell. */
  /* Trailing actions track widens 28 -> 104px while an UNSAVED row is on screen
     (owner 2026-08-07). 28px only ever fitted icon-only buttons, and an
     icon-only 💾 is precisely what cost a real balance collection: the operator
     filled the row, watched the slip uploader turn into a green tick, read that
     as "saved", and navigated away — the payment was never written and the slip
     was left orphaned in R2. The tick means "the FILE reached R2", which is not
     a fact anyone outside this code cares about. So the commit affordance gets
     a WORD, not a glyph. Widening a fixed track (rather than adding an `fr`) is
     the change the note above permits; the 36px lesson was about flexible
     tracks ballooning, not about track width.
     Track sum with an unsaved row:
       112 + 116 + 116 + 140 + 140 + 88 + 140 + 104 = 956 px.
     Read-only (no drafts) stays exactly as it was at 880. */
  const hasUnsavedRows = drafts.length > 0;

  /* ── Leaving with unbooked money (owner 2026-08-07) ────────────────────────
     The marks added earlier say a row is unsaved; they cannot stop anyone
     acting on it. The loss this all comes from was "filled it in and left", and
     a notice you have already walked past is not a guard.

     `beforeunload` covers the exits the browser owns: closing the tab, a
     refresh, typing a new URL — and the COMPANY SWITCH, which hard-reloads the
     app (TopNavbar asks first in its own words).

     It does NOT cover in-app SPA navigation. react-router 6 blocks that only
     through `useBlocker`, which requires a DATA router, and this app mounts a
     plain BrowserRouter + <Routes>. The page-owned exits are guarded
     individually instead (see onUnsavedChange), naming the money. The generic
     form guard (lib/leaveGuard) covers the left nav and workspace tabs for
     forms that hold it; these rows do not hold it.

     SAVED mode only: a DRAFT-mode page (New SO / DO / SI) has its own Save for
     the whole document and its own recovery path, and would otherwise prompt on
     every single exit from a form where every row is legitimately unsaved. */
  const unsavedCount = isSaved ? drafts.length : 0;
  useUnsavedWork(unsavedCount > 0);
  useEffect(() => {
    if (unsavedCount === 0) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsavedCount]);

  const onRegisterCommitAll = (props as SavedModeProps).onRegisterCommitAll;
  useEffect(() => {
    if (!isSaved) return;
    onRegisterCommitAll?.(commitAllDrafts);
    return () => onRegisterCommitAll?.(null);
  }, [isSaved, onRegisterCommitAll, commitAllDrafts]);

  const onUnsavedChange = props.onUnsavedChange;
  useEffect(() => {
    onUnsavedChange?.(unsavedCount);
    return () => onUnsavedChange?.(0);
  }, [unsavedCount, onUnsavedChange]);
  const unsavedCls = isSaved ? paymentsStyles.unsavedCell : '';
  const gridStyle: CSSProperties | undefined = showSlip
    ? {
        gridTemplateColumns:
          `112px 116px 116px 140px 140px 88px 140px ${hasUnsavedRows ? '104px' : '28px'}`,
        minWidth: hasUnsavedRows ? 956 : 880,
      }
    : undefined;

  return (
    <section className={detailStyles.card}>
      <header className={detailStyles.cardHeader}>
        <h2 className={detailStyles.cardTitle}>
          <DollarSign size={14} strokeWidth={1.75} /> Payments
        </h2>
        {props.headerAction}
      </header>
      <div className={detailStyles.cardBody}>
        <div className={paymentsStyles.section}>
          <div className={paymentsStyles.head}>
            <span className={paymentsStyles.headLabel}>
              {savedUnknown ? '—' : totalRowCount} transaction{!savedUnknown && totalRowCount === 1 ? '' : 's'}
              {isSaved && hasUnsavedRows && (
                <span style={{ color: 'var(--c-burnt)', fontWeight: 700 }}>
                  {' · '}{drafts.length} unsaved
                </span>
              )}
            </span>
            {!locked && (
              <button
                type="button"
                className={paymentsStyles.addBtn}
                onClick={addDraft}
                disabled={isSaved && addPayment.isPending}
              >
                <Plus size={14} strokeWidth={1.75} />
                Add Payment
              </button>
            )}
          </div>

          <div className={paymentsStyles.gridScroll}>
          <div className={paymentsStyles.grid} style={gridStyle}>
            <span className={paymentsStyles.headerCell}>
              Date <CalIcon size={12} strokeWidth={1.75} />
            </span>
            <span className={paymentsStyles.headerCell}>
              Method <Tag size={12} strokeWidth={1.75} />
            </span>
            <span className={paymentsStyles.headerCellRight}>
              Amount ({currency}) <DollarSign size={12} strokeWidth={1.75} />
            </span>
            <span className={paymentsStyles.headerCell}>
              Account Sheet <FileText size={12} strokeWidth={1.75} />
            </span>
            <span className={paymentsStyles.headerCell}>
              Approval Code <FileText size={12} strokeWidth={1.75} />
            </span>
            {showSlip && (
              <span className={paymentsStyles.headerCell}>
                Slip <ImageIcon size={12} strokeWidth={1.75} />
              </span>
            )}
            <span className={paymentsStyles.headerCell}>
              Collected By <UserIcon size={12} strokeWidth={1.75} />
            </span>
            <span className={paymentsStyles.headerCell} />

            {savedUnknown && (
              <div className={paymentsStyles.emptyRow} style={{ gridColumn: '1 / -1' }}>
                {savedFailed
                  ? <LoadFailed text="Couldn't load the payments. Some may already be recorded." onRetry={() => void savedRead.refetch()} />
                  : 'Loading…'}
              </div>
            )}
            {!savedUnknown &&
              persistedPayments.length === 0 &&
              drafts.length === 0 && (
              <span className={paymentsStyles.emptyRow} style={{ gridColumn: '1 / -1' }}>
                No payments recorded yet · click "Add Payment" to log a deposit
              </span>
            )}

            {persistedPayments.filter((p) => !isEditingPersisted(p.id)).map((p) => (
              <div className={paymentsStyles.row} key={p.id}>
                <span className={paymentsStyles.cell} data-label="Date" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {formatDate(p.paid_at)}
                </span>
                <span className={paymentsStyles.cell} data-label="Method" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                  <span className={paymentsStyles.methodPill} style={methodPillStyle(p.method)}>
                    {methodDisplay(p)}
                  </span>
                  {p.method === 'merchant' && (p.merchant_provider || p.installment_months) && (
                    <span style={{ fontSize: 'var(--fs-11)', color: 'var(--fg-muted)' }}>
                      {p.merchant_provider ?? '—'}
                      {p.installment_months ? ` · ${p.installment_months}m` : ''}
                    </span>
                  )}
                  {p.method === 'transfer' && p.online_type && (
                    <span style={{ fontSize: 'var(--fs-11)', color: 'var(--fg-muted)' }}>
                      {p.online_type}
                    </span>
                  )}
                  {p.method === 'installment' && (p.merchant_provider || p.installment_months) && (
                    <span style={{ fontSize: 'var(--fs-11)', color: 'var(--fg-muted)' }}>
                      {p.merchant_provider ? `${p.merchant_provider} · ` : ''}
                      {p.installment_months ? `${p.installment_months}m` : ''}
                    </span>
                  )}
                  {isMirror(p) && p.converted_to_so_doc_no && (
                    <span style={{ fontSize: 'var(--fs-11)', color: 'var(--fg-muted)' }}>
                      to <a href={`/scm/sales-orders/${encodeURIComponent(p.converted_to_so_doc_no)}`} style={{ color: 'var(--c-orange)', fontFamily: 'var(--font-mono)' }}>{p.converted_to_so_doc_no}</a>
                    </span>
                  )}
                  {p.method === CONVERTED_METHOD && p.converted_from_so_doc_no && (
                    <span style={{ fontSize: 'var(--fs-11)', color: 'var(--fg-muted)' }}>
                      from <a href={`/scm/sales-orders/${encodeURIComponent(p.converted_from_so_doc_no)}`} style={{ color: 'var(--c-orange)', fontFamily: 'var(--font-mono)' }}>{p.converted_from_so_doc_no}</a>
                    </span>
                  )}
                </span>
                <span className={paymentsStyles.cellRight} data-label="Amount"
                      style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600, ...(isMirror(p) ? { color: 'var(--c-danger, var(--hz-dk-err, #a33))' } : {}) }}>
                  {fmtAmt(p.amount_sen)}
                </span>
                <span className={paymentsStyles.cell} data-label="Account Sheet">
                  {p.account_sheet ?? <span className={detailStyles.muted}>—</span>}
                </span>
                <span className={paymentsStyles.cell} data-label="Approval Code" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {p.approval_code ?? <span className={detailStyles.muted}>—</span>}
                </span>
                {showSlip && (
                  <span className={paymentsStyles.cell} data-label="Slip"
                        style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                    {isSaved ? (
                      <PaymentSlipThumb
                        docNo={(props as SavedModeProps).docNo}
                        payment={p}
                        orderSlipUrl={slipUrl}
                        orderSlipType={slipType}
                      />
                    ) : (
                      <span className={detailStyles.muted}>—</span>
                    )}
                    {/* Attach the proof AFTER the fact (owner 2026-08-07). Until
                        now the slip could only ride along with the INSERT, so a
                        balance collected before its receipt reached the office
                        had no route back to its own proof. Deliberately NOT
                        gated by rowMutable: the same-day window guards the
                        MONEY (amount / method / date), and this touches none of
                        it — a slip that turns up on a later day is exactly the
                        case this exists for. `locked` still applies, so it only
                        shows once the operator has opted into payment edits. */}
                    {isSaved && <ViewOriginalScan kind="payment" documentId={String(p.id)} />}
                    {isSaved && !locked && (
                      <SlipUploadField
                        key={p.slip_key ?? 'none'}
                        required={false}
                        disabled={attachSlip.isPending}
                        onConfirmed={(sid) => attachSlipToPayment(p, sid)}
                        onCleared={() => {}}
                      />
                    )}
                  </span>
                )}
                <span className={paymentsStyles.cell} data-label="Collected By">
                  {p.collected_by_name ?? staffNameById(p.collected_by) ?? <span className={detailStyles.muted}>—</span>}
                </span>
                <span className={paymentsStyles.cell}>
                  {receiptFor && p.method !== CONVERTED_METHOD && (
                    <button
                      type="button"
                      onClick={() => void printReceipt(p.id)}
                      disabled={receiptBusy === p.id}
                      title="Print official receipt"
                      style={{
                        background: 'transparent', border: 'none', padding: 4,
                        cursor: 'pointer', color: 'var(--fg-muted)',
                      }}
                    >
                      <Printer size={14} strokeWidth={1.75} />
                    </button>
                  )}
                  {(!locked || removalOnly) && (
                    <div style={{ display: 'flex', gap: 2, justifyContent: 'flex-end', alignItems: 'center' }}>
                      {/* Same-day EDIT (owner 2026-07-13) — only for a payment
                          recorded today; after MYT midnight it locks (no pencil).
                          A DRAFT SO (draftUnlocked) is never same-day-locked, so
                          every persisted row keeps its pencil while unconfirmed. */}
                      {/* Money moved from a cancelled order is moved back by
                          deleting the row, never edited in place (docs/bugs/0931). */}
                      {!locked && rowMutable(p.created_at) && p.method !== CONVERTED_METHOD && (
                        <button
                          type="button"
                          disabled={editPayment.isPending}
                          onClick={() => beginEditPersisted(p)}
                          title="Edit payment (same-day only)"
                          style={{
                            background: 'transparent', border: 'none', padding: 4,
                            cursor: 'pointer', color: 'var(--fg-muted)',
                          }}
                        >
                          <Pencil size={14} strokeWidth={1.75} />
                        </button>
                      )}
                      {/* Same-day DELETE (owner 2026-07-19) — "删除只有在当天才行".
                          The control is genuinely ABSENT once the window closes,
                          not disabled and not CSS-hidden. The server refuses too
                          (409 payment_edit_locked); this is the courtesy, that is
                          the control. Before this, delete had NO time gate at all
                          while the pencil beside it did — so a months-old payment
                          on a delivered, invoiced SO could be hard-deleted,
                          silently flipping the order from PAID back to owing. */}
                      {rowMutable(p.created_at) && !isMirror(p) && (
                        <button
                          type="button"
                          className={paymentsStyles.trashBtn}
                          disabled={deletePayment.isPending}
                          onClick={async () => {
                            const why = reasonWhyFor(rowVia(p.created_at), reasonOnEvery) ?? (removalOnly ? 'amend' : null);
                            const reason = why ? await askReason(paymentReasonAsk('delete', why)) : '';
                            if (reason === null) return;
                            if (await askConfirm(removalOnly ? {
                              title: `Remove this ${methodDisplay(p)} payment of ${fmtRm(p.amount_sen, currency)} from the cancelled order?`,
                              body: 'Only for money that never came in on this order, such as one swipe keyed on two orders. '
                                + `Its journal entry is reversed on ${p.method === CONVERTED_METHOD ? 'the day the money was moved' : formatDate(p.paid_at)}, not today, `
                                + 'and its draft receipt is removed. It cannot be undone.',
                              confirmLabel: 'Remove',
                              danger: true,
                            } : {
                              title: `Delete this ${methodDisplay(p)} payment of ${fmtRm(p.amount_sen, currency)}?`,
                              body: 'This removes the payment from the order, so the balance owing goes back up. It cannot be undone.',
                              confirmLabel: 'Delete',
                              danger: true,
                            })) {
                              deletePayment.mutate(
                                { docNo: (props as SavedModeProps).docNo, id: p.id, version: p.version, ...(reason ? { reason } : {}) },
                                { onError: (e) => { void notify({ title: 'Payment not removed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' }); } },
                              );
                            }
                          }}
                          title={removalOnly ? 'Remove payment (Finance — cancelled order)' : 'Remove payment (same-day only)'}
                        >
                          <Trash2 size={14} strokeWidth={1.75} />
                        </button>
                      )}
                    </div>
                  )}
                </span>
              </div>
            ))}

            {/* In-flight draft rows (SAVED + DRAFT).

                These are NOT payments yet. Nothing in the row used to say so:
                it sat flush with the persisted rows above it, in the same
                columns, and its only tell was a 14px 💾 glyph at the far right.
                An operator filled one in, attached the slip, saw the uploader's
                green tick and left — RM 6,400 never booked, slip orphaned in R2
                (owner 2026-08-07, live on prod). The row now says what it is,
                in words, in the reading position, and carries a Save button
                with a label. */}
            {drafts.map((d) => {
              const slipProblem = slipDateProblem(d, todayMyt(), mayBackdateSlip);
              return (
              <div className={paymentsStyles.row} key={d.uid}>
                <span className={`${paymentsStyles.cell} ${unsavedCls}`} data-label="Date"
                      style={{ flexDirection: 'column', alignItems: 'stretch', gap: 2 }}>
                  {isSaved && (
                    <span className={paymentsStyles.unsavedPill}>Unsaved</span>
                  )}
                  <DateField
                    fullWidth
                    className={paymentsStyles.inlineInput}
                    value={d.paidAt ?? ''}
                    disabled={locked}
                    /* No future day for a non-backdater. No lower bound: an older
                       slip goes to an admin as a request (owner 2026-09-30). */
                    max={mayBackdateSlip ? undefined : slipWindow.max}
                    invalid={slipProblem !== null}
                    onChange={(iso) => patchDraft(d.uid, { paidAt: iso })}
                  />
                  {slipProblem && (
                    <span className={paymentsStyles.fieldProblem}>{needsRequest(d) ? REQUEST_HINT : slipProblem}</span>
                  )}
                </span>
                <span className={`${paymentsStyles.cell} ${unsavedCls}`} data-label="Method" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
                  <select
                    className={paymentsStyles.inlineSelect}
                    value={d.methodLabel}
                    disabled={locked}
                    onChange={(e) => {
                      const next = e.target.value;
                      patchDraft(d.uid, {
                        methodLabel: next,
                        merchantProvider:       next === 'Merchant' || next === 'Installment'
                          ? d.merchantProvider : '',
                        installmentMonthsLabel: next === 'Merchant' || next === 'Installment'
                          ? d.installmentMonthsLabel : '',
                        onlineType:             next === 'Online'   ? d.onlineType       : '',
                        convertedFromDocNo:     next === CONVERT_LABEL ? (d.convertedFromDocNo ?? '') : '',
                      });
                    }}
                  >
                    {methodOpts.map((m) => (
                      <option key={m.id} value={m.value}>{m.label}</option>
                    ))}
                    {/* Money moved from another order (docs/bugs/0931) — always offered:
                        the source may be any customer's, named by number below. */}
                    <option value={CONVERT_LABEL}>{CONVERT_LABEL}</option>
                    {d.methodLabel && !methodOpts.some((m) => m.value === d.methodLabel) && (
                      <option value={d.methodLabel}>{d.methodLabel}</option>
                    )}
                  </select>

                  {/* L2 — the order the money comes from; picking one fills the
                      amount with what it may give when the row is still empty
                      (docs/bugs/0931; a live order gives what is above its floor). */}
                  {d.methodLabel === CONVERT_LABEL && (
                    <select
                      className={paymentsStyles.inlineSelect}
                      style={{ fontSize: 'var(--fs-11)' }}
                      value={d.convertedFromDocNo ?? ''}
                      disabled={locked}
                      onChange={(e) => {
                        const from = e.target.value;
                        const src = convertSources.find((s) => s.docNo === from);
                        patchDraft(d.uid, { convertedFromDocNo: from, ...(src && d.amountSen <= 0 ? { amountSen: src.movableSen } : {}) });
                      }}
                      aria-label="Cancelled order"
                    >
                      <option value="">— Order the money comes from —</option>
                      {convertSources.map((s) => (
                        <option key={s.docNo} value={s.docNo}>{s.docNo} · {fmtRm(s.movableSen, currency)} {s.keepSen > 0 ? 'can move' : 'left'}</option>
                      ))}
                      {d.convertedFromDocNo && !convertSources.some((s) => s.docNo === d.convertedFromDocNo) && (
                        <option value={d.convertedFromDocNo}>{d.convertedFromDocNo}</option>
                      )}
                    </select>
                  )}
                  {d.methodLabel === CONVERT_LABEL && !locked && (
                    <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                      <ConvertOrderSearch picker={morePicker} into={savedDocNo}
                        onPick={(src) => { takeSourceInto(d.uid, d.amountSen, src); }} onEnter={() => void addSourceTo(d.uid, d.amountSen)}
                        ariaLabel="Another order" placeholder="Another order: number, customer or phone"
                        className={paymentsStyles.inlineSelect} style={{ fontSize: 'var(--fs-11)', minWidth: 200 }} />
                      <button type="button" disabled={morePicker.busy} onClick={() => void addSourceTo(d.uid, d.amountSen)}
                        style={{ fontSize: 'var(--fs-11)', padding: '2px 8px', border: '1px solid var(--c-line, rgba(34,31,32,0.2))', borderRadius: 6, background: 'transparent', cursor: 'pointer' }}>Add</button>
                      {morePicker.note && <span style={{ fontSize: 'var(--fs-11)', color: 'var(--c-danger, var(--hz-dk-err, #a33))' }}>{morePicker.note}</span>}
                    </span>
                  )}
                  {d.methodLabel === 'Merchant' && (
                    <>
                      <select
                        className={paymentsStyles.inlineSelect}
                        style={{ fontSize: 'var(--fs-11)' }}
                        value={d.merchantProvider}
                        disabled={locked}
                        onChange={(e) => patchDraft(d.uid, { merchantProvider: e.target.value })}
                        aria-label="Merchant bank"
                      >
                        <option value="">— Bank —</option>
                        {merchantOpts.map((m) => (
                          <option key={m.id} value={m.value}>{m.label}</option>
                        ))}
                        {d.merchantProvider && !merchantOpts.some((m) => m.value === d.merchantProvider) && (
                          <option value={d.merchantProvider}>{d.merchantProvider}</option>
                        )}
                      </select>
                      <select
                        className={paymentsStyles.inlineSelect}
                        style={{ fontSize: 'var(--fs-11)' }}
                        value={d.installmentMonthsLabel}
                        disabled={locked}
                        onChange={(e) => patchDraft(d.uid, { installmentMonthsLabel: e.target.value })}
                        aria-label="Installment plan"
                      >
                        <option value="">— Plan —</option>
                        {installmentOpts.map((m) => (
                          <option key={m.id} value={m.value}>{m.label}</option>
                        ))}
                        {d.installmentMonthsLabel && !installmentOpts.some((m) => m.value === d.installmentMonthsLabel) && (
                          <option value={d.installmentMonthsLabel}>{d.installmentMonthsLabel}</option>
                        )}
                      </select>
                    </>
                  )}

                  {d.methodLabel === 'Online' && (
                    <select
                      className={paymentsStyles.inlineSelect}
                      style={{ fontSize: 'var(--fs-11)' }}
                      value={d.onlineType}
                      disabled={locked}
                      onChange={(e) => patchDraft(d.uid, { onlineType: e.target.value })}
                      aria-label="Online sub-type"
                    >
                      <option value="">— Type —</option>
                      {onlineOpts.map((o) => (
                        <option key={o.id} value={o.value}>{o.label}</option>
                      ))}
                      {d.onlineType && !onlineOpts.some((o) => o.value === d.onlineType) && (
                        <option value={d.onlineType}>{d.onlineType}</option>
                      )}
                    </select>
                  )}

                  {/* L2 — Installment cascade: pick the Bank + the plan (term).
                      Bank added 2026-07-19 (owner: "Installment 要能选银行的") — the
                      same picker/source Merchant uses (payment_merchant), since the
                      bank drives the EPP/installment fee. Optional (no gate), so a
                      bank-less installment still books (backend derives 'Card
                      terminal' for the Account Sheet). */}
                  {d.methodLabel === 'Installment' && (
                    <>
                      <select
                        className={paymentsStyles.inlineSelect}
                        style={{ fontSize: 'var(--fs-11)' }}
                        value={d.merchantProvider}
                        disabled={locked}
                        onChange={(e) => patchDraft(d.uid, { merchantProvider: e.target.value })}
                        aria-label="Installment bank"
                      >
                        <option value="">— Bank —</option>
                        {merchantOpts.map((m) => (
                          <option key={m.id} value={m.value}>{m.label}</option>
                        ))}
                        {d.merchantProvider && !merchantOpts.some((m) => m.value === d.merchantProvider) && (
                          <option value={d.merchantProvider}>{d.merchantProvider}</option>
                        )}
                      </select>
                      <select
                        className={paymentsStyles.inlineSelect}
                        style={{ fontSize: 'var(--fs-11)' }}
                        value={d.installmentMonthsLabel}
                        disabled={locked}
                        onChange={(e) => patchDraft(d.uid, { installmentMonthsLabel: e.target.value })}
                        aria-label="Installment plan"
                      >
                        <option value="">— Plan —</option>
                        {installmentOpts.map((m) => (
                          <option key={m.id} value={m.value}>{m.label}</option>
                        ))}
                        {d.installmentMonthsLabel && !installmentOpts.some((m) => m.value === d.installmentMonthsLabel) && (
                          <option value={d.installmentMonthsLabel}>{d.installmentMonthsLabel}</option>
                        )}
                      </select>
                    </>
                  )}

                </span>
                <span className={`${paymentsStyles.cellRight} ${unsavedCls}`} data-label="Amount">
                  <MoneyInput
                    bare allowBlank
                    valueSen={d.amountSen === 0 ? null : d.amountSen}
                    inputClassName={paymentsStyles.inlineInputRight}
                    placeholder="0"
                    disabled={locked}
                    onCommit={(sen) => patchDraft(d.uid, { amountSen: sen ?? 0 })}
                  />
                </span>
                <span className={`${paymentsStyles.cell} ${unsavedCls}`} data-label="Account Sheet">
                  <input
                    type="text"
                    className={`${paymentsStyles.inlineInput} ${paymentsStyles.placeholderHint}`}
                    placeholder="e.g. AKHC 3809"
                    value={d.accountSheet}
                    disabled={locked}
                    onChange={(e) => patchDraft(d.uid, { accountSheet: e.target.value })}
                  />
                </span>
                <span className={`${paymentsStyles.cell} ${unsavedCls}`} data-label="Approval Code">
                  <input
                    type="text"
                    className={paymentsStyles.inlineInput}
                    value={d.approvalCode}
                    disabled={locked}
                    onChange={(e) => patchDraft(d.uid, { approvalCode: e.target.value })}
                  />
                </span>
                {showSlip && (
                  <span className={`${paymentsStyles.cell} ${unsavedCls}`} data-label="Slip">
                    {(() => {
                      const editedRow = d.editingPersistedId
                        ? persistedPayments.find((p) => p.id === d.editingPersistedId)
                        : undefined;
                      return editedRow ? (
                        <div style={{ marginBottom: 4 }}>
                          <PaymentSlipThumb
                            docNo={(props as SavedModeProps).docNo}
                            payment={editedRow}
                            orderSlipUrl={slipUrl}
                            orderSlipType={slipType}
                          />
                        </div>
                      ) : null;
                    })()}
                    {/* The proof is REQUIRED on a new row (owner 2026-10-13, lib/payment-slip-gate);
                        Save waits on it. An edit of a booked row keeps the slip it has. */}
                    <SlipUploadField
                      required={!d.editingPersistedId}
                      disabled={locked}
                      onConfirmed={(sid) => patchDraft(d.uid, { slipUploadSessionId: sid })}
                      onCleared={() => patchDraft(d.uid, { slipUploadSessionId: null })}
                      onImageScan={(file) => scanReceiptIntoRow(d.uid, file)}
                    />
                  </span>
                )}
                <span className={`${paymentsStyles.cell} ${unsavedCls}`} data-label="Collected By">
                  <select
                    className={paymentsStyles.inlineInputUser}
                    value={d.collectedBy}
                    disabled={locked}
                    onChange={(e) => patchDraft(d.uid, { collectedBy: e.target.value })}
                  >
                    <option value="">—</option>
                    {(() => {
                      const allowed = props.collectedByAllowedIds;
                      const active = pickableStaff;
                      const filtered = allowed
                        ? active.filter((s) =>
                            allowed.has(s.id) ||
                            s.id === d.collectedBy ||
                            s.id === defaultStaffId,
                          )
                        : active;
                      return sortByText(filtered).map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ));
                    })()}
                  </select>
                </span>
                <span className={`${paymentsStyles.cell} ${unsavedCls}`}>
                  <div style={{ display: 'flex', gap: 2, justifyContent: 'flex-end', alignItems: 'center' }}>
                    {/* DRAFT mode slip uploader — opt-in via slipUpload prop.
                        Only the SO-route batching page (SalesOrderNew) sets
                        slipUpload; DO / SI / consignment pages do NOT, so their
                        tables render no uploader (the endpoint doesn't accept
                        one). Required-marked (owner 2026-10-13): the New-SO
                        save is blocked by slipMissingProblem until every keyed
                        row carries its slip. A converted row needs none. */}
                    {!isSaved && (props as DraftModeProps).slipUpload && (
                      <SlipUploadField
                        required={d.methodLabel !== CONVERT_LABEL}
                        disabled={locked}
                        onConfirmed={(sid) => patchDraft(d.uid, { slipUploadSessionId: sid })}
                        onCleared={() => patchDraft(d.uid, { slipUploadSessionId: null })}
                        onImageScan={(file) => scanReceiptIntoRow(d.uid, file)}
                      />
                    )}
                    {isSaved && (() => {
                      /* Owner 2026-07-13 — commit needs an amount > 0 (slip is
                         optional now). Spec 1 — a chosen method also needs its
                         required sub-field(s). */
                      const noAmount = d.amountSen <= 0;
                      const missing  = missingMethodSubField(d);
                      /* No slip (owner 2026-10-13): no Save, and no request either. */
                      const noSlip   = slipMissingProblem(d);
                      const asRequest = !noAmount && !missing && !noSlip && needsRequest(d);
                      const blocked  = noAmount || missing !== null || noSlip !== null || (slipProblem !== null && !asRequest);
                      const title = noAmount ? 'Enter an amount > 0 first'
                        : missing ? `Pick the ${missing} for this ${d.methodLabel} payment first`
                        : noSlip ?? (asRequest ? REQUEST_HINT : slipProblem ?? (d.editingPersistedId ? 'Save changes' : 'Save payment'));
                      return (
                        <button
                          type="button"
                          className={paymentsStyles.saveBtn}
                          onClick={() => commitDraft(d)}
                          disabled={locked || addPayment.isPending || raiseBackdate.isPending || rowLock.isLocked(d.uid) || blocked}
                          title={title}
                        >
                          <Save size={13} strokeWidth={1.75} />
                          {addPayment.isPending || raiseBackdate.isPending || rowLock.isLocked(d.uid) ? 'Saving…' : asRequest ? 'Request approval' : 'Save'}
                        </button>
                      );
                    })()}
                    <button
                      type="button"
                      className={paymentsStyles.trashBtn}
                      onClick={() => {
                        if (d.idempotencyKey) discardedKeys.current.add(d.idempotencyKey);
                        removeDraft(d.uid);
                        if (isSaved) (props as SavedModeProps).onDraftDiscarded?.(d);
                      }}
                      title="Discard"
                      disabled={locked}
                    >
                      <Trash2 size={14} strokeWidth={1.75} />
                    </button>
                    {receiptFor?.persistedIds?.has(d.uid) === true && (
                      <button
                        type="button"
                        onClick={() => void printReceipt(d.uid)}
                        disabled={receiptBusy === d.uid}
                        title="Print official receipt"
                        style={{
                          background: 'transparent', border: 'none', padding: 4,
                          cursor: 'pointer', color: 'var(--fg-muted)',
                        }}
                      >
                        <Printer size={14} strokeWidth={1.75} />
                      </button>
                    )}
                  </div>
                </span>
              </div>
              );
            })}
            {savedFailed && drafts.some((d) => d.amountSen <= 0) && (
              <p className="px-2 pt-2 text-[12px] text-ink-muted" style={{ gridColumn: '1 / -1' }}>
                The amount is blank because the earlier payments did not load. Type what you are collecting now.
              </p>
            )}
          </div>
          </div>

          <div className={paymentsStyles.summary}>
            <span className={paymentsStyles.summaryLabel}>
              Deposit Paid <DollarSign size={12} strokeWidth={1.75} />
            </span>
            <span className={paymentsStyles.summaryValueAccent}>
              {savedUnknown ? '—' : fmtRm(paidSen, currency)}
            </span>
            <span className={paymentsStyles.summaryLabel}>
              Balance <DollarSign size={12} strokeWidth={1.75} />
            </span>
            <span
              className={
                savedUnknown ? paymentsStyles.balanceClear
                  : balanceSen > 0 ? paymentsStyles.balanceOutstanding
                  : overCollected ? paymentsStyles.balanceCredit
                    : paymentsStyles.balanceClear
              }
            >
              {savedUnknown ? '—' : fmtRm(balanceSen, currency)}
              {!savedUnknown && overCollected && (
                <span style={{ marginLeft: 8, fontSize: 'var(--fs-11)' }}>· OVER-COLLECTED</span>
              )}
              {!savedUnknown && !overCollected && grandTotal > 0 && paidSen >= grandTotal && (
                <span style={{ marginLeft: 8, fontSize: 'var(--fs-11)' }}>· PAID</span>
              )}
            </span>
          </div>
          {isSaved && <RefundsLine docNo={(props as SavedModeProps).docNo} />}
          {isSaved && <BackdateRequestsPanel docNo={(props as SavedModeProps).docNo} />}
          {/* A CANCELLED order's money and its two exits — refund or convert
              (docs/bugs/0931); the panel decides for itself whether to show. */}
          {isSaved && <OrderMoneyPanel docNo={(props as SavedModeProps).docNo} />}
        </div>
      </div>
    </section>
  );
};

export const PaymentsTable = memo(PaymentsTableInner) as typeof PaymentsTableInner;
