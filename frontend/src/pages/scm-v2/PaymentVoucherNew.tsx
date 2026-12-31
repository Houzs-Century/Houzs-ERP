
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Save, Trash2, X, Send } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { AddLineButton } from '../../vendor/scm/components/AddLineButton';
import { useCreatePaymentVoucher, useSubmitPaymentVoucher, usePaymentVoucherDetail, useSupplierAdvances, usePvReservations, NO_RESERVATIONS, useExtractBills, useUploadPvFile, useRefundSource, useExtractRequestBill, fileToBase64, type BillExtraction, type ExtractedBill, type VendorMemory, type PvFilePayload } from '../../vendor/scm/lib/payment-voucher-queries';
import { aiReadStageNote } from '../../vendor/scm/lib/ai-read-job';
import { docFileMime } from '../../vendor/scm/lib/doc-file-mime';
import { useUnsavedWork } from '../../lib/unsavedWork';
import { pvFilesTakenOver, takePvFiles } from '../../vendor/scm/lib/pv-file-handoff';
import { useIdempotencyKey } from '../../lib/idempotency';
import { useAccounts, useAccountRoles, postableAccounts, type Account } from '../../vendor/scm/lib/accounting-queries';
import { useSaveHotkey, SAVE_HOTKEY_HINT } from '../../vendor/scm/lib/use-save-hotkey';
import { upperFill } from '../../vendor/scm/lib/ocr-fill';
import { useLineAccountSuggestions } from '../../vendor/scm/lib/line-account-suggest';
import { useSupplierOpenPurchaseInvoices } from '../../vendor/scm/lib/purchase-invoice-queries';
import { useApInvoices } from '../../vendor/scm/lib/ap-invoice-queries';
import { useSuppliers, useSupplierDetail } from '../../vendor/scm/lib/suppliers-queries';
import { useActiveCurrencies, rateFor } from '../../vendor/scm/lib/currencies-queries';
import { CurrencySelect } from '../../vendor/scm/components/CurrencySelect';
import { sortByText } from '../../vendor/scm/lib/sort-options';
import { todayMyt } from '../../vendor/scm/lib/dates';
import { MoneyInput } from '../../vendor/scm/components/MoneyInput';
import { ActionResultDialog } from '../../vendor/scm/components/ActionResultDialog';
import { DateField } from '../../vendor/scm/components/DateField';
import { AccountSelect } from '../../vendor/scm/components/AccountSelect';
import { SupplierFinanceReminder, SupplierPayTo } from '../../vendor/scm/components/SupplierFinanceReminder';
import { EventSelect } from '../../vendor/scm/components/EventSelect';
import { EventSuggestions } from '../../vendor/scm/components/EventSuggestions';
import type { EventSuggestion } from '../../vendor/scm/lib/event-queries';
import { useBillMatches, usePaymentRequest, usePaymentRequestsByIds } from '../../vendor/scm/lib/payment-request-queries';
import { prefillFromRequests, requestIdsOf } from './pv-from-requests';
import { NO_PAY_TO, isBlankPayTo, payToBody, payToOf, payToOfVoucher, samePayTo, type PayTo } from './pv-pay-to';
import { PvPayToFields } from './PvPayToFields';
import { AP_DRAFT_PARAM, dropApPaymentDraft, keepApPaymentDraft, readApPaymentDraft } from './ap-payment-draft';
import { FinanceDocLink, financeDocHref } from './finance/FinanceDocLink';
import { rememberReturnScroll, useReturnScroll } from '../../lib/returnScroll';
import { BillMatchesNote } from '../../vendor/scm/components/RequestBill';
import { SearchCombo } from '../../vendor/scm/components/SearchCombo';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import styles from './SalesOrderDetail.module.css';
import { PageHeader } from '../../components/Layout';
import { BackToPile } from '../../vendor/scm/components/BackToPile';
import { resolveFxRate, deriveRateFromMyrPaid } from './fx-rate';

import { fmtMoneySen, fmtSen } from '../../../../shared/src/vendor/shared/format';
import { afterCreatePath, sourceDocPath } from '../../lib/returnToSource';
import { useToastOptional } from '../../hooks/useToast';
import { useAuth as useHouzsAuthNew } from '../../auth/AuthContext';
import { FormTouchScope } from '../../components/FormTouchScope';
import { LoadFailed } from '../../components/LoadFailed';
import { useFormTouched, useLeaveGuard } from '../../hooks/useLeaveGuard';
const ICON    = { size: 16, strokeWidth: 1.75 } as const;
const SM_ICON = { size: 14, strokeWidth: 1.75 } as const;

const fmtRm = (centi: number | null | undefined, currency = 'MYR'): string => {
  const v = centi ?? 0;
  return fmtMoneySen(v, currency);
};

type PvPurpose = 'SUPPLIER_PAYMENT' | 'FREIGHT' | 'OTHER' | 'CUSTOMER_REFUND';

type DraftLine = {
  rid:              string;
  description:      string;
  debitAccountCode: string;
  amountSen:      number;
  /** The event this line's money is for (owner 2026-09-30, 5a) — null = none. */
  projectId:        number | null;
};

const newLine = (): DraftLine => ({
  rid:              `l${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  description:      '',
  debitAccountCode: '',
  amountSen:      0,
  projectId:        null,
});

type PiAlloc = {
  piId:               string;
  kind:               'PI' | 'API';
  invoiceNumber:      string;
  supplierInvoiceRef: string | null;
  invoiceDate:        string | null;
  /** The invoice's own total — shown beside what is left (owner 2026-09-07:
      我要显示 invoice 的原本 amount). */
  totalSen:           number;
  outstandingSen:   number;
  amountSen:        number;
};

export const PaymentVoucherNew = () => {
  const navigate = useNavigate();
  const { touched: formTouched, markTouched } = useFormTouched();
  const { allowLeave } = useLeaveGuard(formTouched, null);
  /* TWO DOCUMENTS, ONE PAGE (the owner, 2026-08-30, AutoCount in hand: 正常
     auto count是可以选payment voucher / AP Payment). ?type=ap is the AP
     Payment: supplier required, the PI list IS the document (tick to pay in
     full, type for partial), and the GL debit is the AP control account —
     written by the page, never picked by hand. Without ?type it is the plain
     Payment Voucher: expense lines only, no supplier, no PI section. */
  const [searchParams, setSearchParams] = useSearchParams();
  const isAp = searchParams.get('type') === 'ap';
  const isRefund = searchParams.get('type') === 'refund';
  const keepId = isAp ? searchParams.get(AP_DRAFT_PARAM) : null;
  const [kept] = useState(() => readApPaymentDraft(keepId));
  useEffect(() => { if (kept) markTouched(); }, [kept, markTouched]);
  const create   = useCreatePaymentVoucher();
  const idemKey  = useIdempotencyKey();
  const saving   = create.isPending;

  const accountsQ = useAccounts();
  /* The whole chart goes in: a header whose children are all retired is still
     a header (docs/bugs/0693). */
  const accounts  = useMemo<Account[]>(() => postableAccounts(accountsQ.data?.accounts ?? []), [accountsQ.data]);
  /* Paid From offers MONEY only (owner: paid from 应该只能选cash 和银行) — the
     server refuses anything else anyway; the picker just stops offering it. */
  const moneyAccounts = useMemo<Account[]>(() => accounts.filter((a) => a.acc_money === true), [accounts]);
  const rolesQ = useAccountRoles();

  const suppliersQ = useSuppliers({ status: 'ACTIVE' });

  const [payeeName, setPayeeName]                 = useState<string>(kept?.payeeName ?? '');
  /* ?supplier= — opened from a purchase invoice's Record payment (docs/bugs/0889). */
  const [supplierId, setSupplierId]               = useState<string>(() => kept?.supplierId ?? (isAp ? searchParams.get('supplier') ?? '' : ''));
  const purpose: PvPurpose = isRefund ? 'CUSTOMER_REFUND' : isAp ? 'SUPPLIER_PAYMENT' : 'OTHER';
  const [creditAccountCode, setCreditAccountCode] = useState<string>(kept?.creditAccountCode ?? '');
  useEffect(() => {
    const dflt = rolesQ.data?.roles.BANK_PAY_DEFAULT ?? rolesQ.data?.roles.BANK_DEFAULT;
    if (!dflt || creditAccountCode) return;
    if (moneyAccounts.some((a) => a.account_code === dflt)) setCreditAccountCode(dflt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rolesQ.data, moneyAccounts]);
  const [voucherDate, setVoucherDate]             = useState<string>(() => kept?.voucherDate ?? todayMyt());
  const [notes, setNotes]                         = useState<string>(kept?.notes ?? '');
  /* The bank it pays into, in fields of its own (owner 2026-11-08; pv-pay-to.ts). */
  const [payTo, setPayTo]                         = useState<PayTo>(kept?.payTo ?? NO_PAY_TO);
  const [bankChargeSen, setBankChargeSen]         = useState<number>(kept?.bankChargeSen ?? 0);
  const [tfDueDate, setTfDueDate]                 = useState<string>(kept?.tfDueDate ?? '');
  const [tfInterestSen, setTfInterestSen]         = useState<number | null>(kept?.tfInterestSen ?? null);
  /* The bill's own number and date (owner 2026-10-01: 同一张单 — the same pair on
     another request, voucher or AP invoice is said out loud, never refused). */
  const [billRef, setBillRef]                     = useState<string>('');
  const [billDate, setBillDate]                   = useState<string>('');
  /* 欠正式单 (item 3): paid on a proforma or quotation — the official invoice is
     still owed. Finance's tick, pre-ticked when the reader read either word. */
  const [officialOwed, setOfficialOwed]           = useState<boolean>(false);
  /* Finance's remark on what to follow up (owner 2026-10-08) — sent with the tick. */
  const [officialNote, setOfficialNote]           = useState<string>('');
  const takeProvisional = (kind: BillExtraction['documentKind']) => { if (kind === 'proforma' || kind === 'quotation') setOfficialOwed(true); };
  const takeBillPair = (no: string | null | undefined, date: string | null | undefined) => {
    if (no && !no.includes(',')) setBillRef((prev) => prev.trim() ? prev : (upperFill(no) ?? no));
    if (date) setBillDate((prev) => prev || date);
  };

  /* Internal transfer INSIDE the PV (GL redesign item 10, owner: 不能直接在
     pv 那边开转账就好吗) — same document, same Draft→Checked→Approved chain,
     same per-bank number series. The "payee" becomes one of our own money
     accounts and the lines collapse to a single Dr <destination> leg; the
     server refuses destination === Paid From (same_account). PV mode only —
     an AP Payment settles suppliers by definition. */
  const [isTransfer, setIsTransfer]               = useState(false);
  const [toAccountCode, setToAccountCode]         = useState<string>('');
  const [transferAmount, setTransferAmount]       = useState<string>('');
  const transferSen = Math.round((Number(transferAmount) || 0) * 100);
  const toAccount = moneyAccounts.find((a) => a.account_code === toAccountCode) ?? null;

  const location = useLocation();
  const extract = useExtractBills();
  const [scanNote, setScanNote] = useState<string | null>(null);
  /* The events the scanned bill points at (owner 2026-09-30, 6a) — offered
     beside the header's event, set only when a person presses Use. */
  const [eventSuggestions, setEventSuggestions] = useState<EventSuggestion[]>([]);
  /* The scanned bill's own bytes, waiting to ATTACH once the voucher exists
     (owner 2026-09-03: print pv include ocr 的文件一起 — so the file must
     live with the voucher, not die with this tab). Filled by the batch
     screen's hand-off or by this page's own Scan bill; uploaded after a
     successful save, in scan order. */
  const [pendingFiles, setPendingFiles] = useState<PvFilePayload[]>([]);
  useUnsavedWork(pendingFiles.length > 0);
  useEffect(() => { if (pendingFiles.length > 0) pvFilesTakenOver(); }, [pendingFiles]);
  const uploadPvFile = useUploadPvFile();
  const [printedName, setPrintedName] = useState<string | null>(null);
  const applyExtraction = (ex: BillExtraction, extras?: { lines?: Array<{ description: string | null; amountSen: number | null }>; memory?: VendorMemory | null }) => {
    setPrintedName(ex.vendorName?.trim() || null);
    const payee = extras?.memory?.payeeName ?? ex.vendorName;
    if (payee) setPayeeName((prev) => prev.trim() ? prev : payee);
    /* The voucher stays dated TODAY — the bill's date no longer overwrites it
       (owner 2026-09-08: 普通 payment scan bill 可以 default 放今天吗 → 做): the
       voucher's date is when he records the payment. The bill's number and date
       ride in their own fields (Bill no., Bill date), so nothing read is lost —
       and no longer in the Remark (owner 2026-11-09: 不要像之前一样显示bill no.):
       the Description reads the bill's items. The AP invoice form keeps the
       bill's date — there it IS the invoice date. */
    takeBillPair(ex.invoiceNumber, ex.invoiceDate);
    takeProvisional(ex.documentKind);
    const rememberedAccount = extras?.memory?.debitAccountCode ?? '';
    const srcLines = extras?.lines ?? ex.lines;
    const drafts = srcLines
      .filter((l) => l.amountSen != null && l.amountSen > 0)
      .map((l) => ({ ...newLine(), description: upperFill(l.description) ?? '', amountSen: l.amountSen!, debitAccountCode: rememberedAccount }));
    if (drafts.length === 0 && ex.totalSen != null && ex.totalSen > 0) {
      /* No items read: the line says so, never the bill's number (owner 2026-11-09) —
         the bill number is in Bill no.; the operator types what it is for. */
      drafts.push({ ...newLine(), description: upperFill('As per bill') ?? '', amountSen: ex.totalSen, debitAccountCode: rememberedAccount });
    }
    if (drafts.length > 0) { setLines(drafts); accountSuggest.filled(drafts.map((l) => l.rid)); }
  };
  useEffect(() => {
    const st = location.state as { billPrefill?: { extraction: BillExtraction; lines?: Array<{ description: string | null; amountSen: number | null }>; memory?: VendorMemory | null; eventSuggestions?: EventSuggestion[] } } | null;
    if (st?.billPrefill) {
      applyExtraction(st.billPrefill.extraction, { lines: st.billPrefill.lines, memory: st.billPrefill.memory });
      setEventSuggestions(st.billPrefill.eventSuggestions ?? []);
      const carried = takePvFiles();
      if (carried.length > 0) setPendingFiles(carried);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onScanFiles = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setScanNote('Reading the bill…');
    try {
      const files = await Promise.all([...list].map(async (f) => ({
        name: f.name, mime: docFileMime(f),
        dataBase64: await fileToBase64(f),
      })));
      const res = await extract.mutateAsync({ bills: [{ files }], onStage: (_i, stage) => { setScanNote(aiReadStageNote(stage, 'the bill')); } });
      const bill = res.bills[0];
      if (!bill) { setScanNote('The bill could not be read.'); return; }
      if (!bill.ok) { setScanNote(bill.reason); return; }
      applyExtraction(bill.extraction, { memory: bill.memory });
      setEventSuggestions(bill.eventSuggestions ?? []);
      setPendingFiles(files);
      setScanNote([
        'Read — check every figure before saving.',
        bill.supplierMatch ? `Looks like supplier ${bill.supplierMatch.name}.` : null,
        bill.memory?.debitAccountCode
          ? `Accounts filled from your past ${bill.memory.payeeName ?? 'same-vendor'} bills — check each line.`
          : null,
        bill.extraction.totalSen == null ? 'The TOTAL was not readable — enter it yourself.' : null,
        'Nothing is saved until you press Save.',
      ].filter(Boolean).join(' '));
    } catch (e) {
      setScanNote(e instanceof Error ? e.message : 'The bill could not be read.');
    }
  };
  const [exchangeRate, setExchangeRate]           = useState<string>(kept?.exchangeRate ?? '1');
  const [rateSource, setRateSource]               = useState<'auto' | 'rate' | 'myr'>(kept?.rateSource ?? 'auto');
  const [myrPaidSen, setMyrPaidSen]               = useState<number | null>(kept?.myrPaidSen ?? null);
  const [currencyOverride, setCurrencyOverride]   = useState<string | null>(kept?.currencyOverride ?? null);
  const [lines, setLines]                         = useState<DraftLine[]>([newLine()]);
  const accountSuggest = useLineAccountSuggestions<string>(
    !isAp && !isRefund && !isTransfer && !searchParams.get('copyFrom') ? { supplierId: null, payeeName } : null,
    lines,
    (byRid) => setLines((prev) => prev.map((l) => { const a = byRid.get(l.rid); return a ? { ...l, debitAccountCode: a } : l; })),
    [],
  );
  const [defaultEvent, setDefaultEvent]           = useState<number | null>(null);
  const [dialog, setDialog] = useState<{ title: string; body: string; goTo?: string; goLabel?: string } | null>(null);
  const [refundType, setRefundType]         = useState<'SO' | 'SI'>('SO');
  const [refundDocInput, setRefundDocInput] = useState<string>('');
  const [refundDocNo, setRefundDocNo]       = useState<string>('');
  const [refundAmountSen, setRefundAmountSen] = useState<number | null>(null);
  /* Answering a refund request (owner 2026-10-14): its own amount is not held against it. */
  const refundForRequest = isRefund ? searchParams.get('fromRequest') : null;
  const refundQ = useRefundSource(refundType, isRefund ? refundDocNo : '', null, refundForRequest);
  const refundSrc = isRefund && refundQ.data ? refundQ.data.source : null;
  useEffect(() => {
    if (!refundSrc) { setRefundAmountSen(null); return; }
    setRefundAmountSen((prev) => (prev == null || prev > refundSrc.refundableSen ? refundSrc.refundableSen : prev));
  }, [refundSrc]);
  const refundError = refundQ.isError ? (refundQ.error instanceof Error ? refundQ.error.message : 'The document could not be read.') : null;

  /* ── Copy as new (the owner, 2026-09-03, AutoCount in hand) ─────────────
     ?copyFrom=<pvId> pre-fills CONTENT from an existing voucher — payee,
     supplier, Paid From, lines, notes, currency+rate — and NOTHING with an
     identity: fresh number, today's date, approvals restart at raw Draft,
     no PI applied (the source's bills may already be knocked off). The list
     row / detail button choose ?type=ap when the source is an AP Payment,
     so an AP copies to an AP. */
  const copyFrom = searchParams.get('copyFrom');
  const copyQ = usePaymentVoucherDetail(copyFrom);
  const copyApplied = useRef(kept != null);
  useEffect(() => {
    if (!copyFrom || copyApplied.current || !copyQ.data) return;
    copyApplied.current = true;
    const v = copyQ.data.paymentVoucher as Record<string, unknown>;
    setPayeeName(String(v.payee_name ?? ''));
    if (v.supplier_id) setSupplierId(String(v.supplier_id));
    if (v.credit_account_code) setCreditAccountCode(String(v.credit_account_code));
    if (v.notes) setNotes(String(v.notes));
    setPayTo(payToOfVoucher(v));
    if (v.purpose === 'CUSTOMER_REFUND' && v.refund_source_doc_no) {
      setRefundType(v.refund_source_type === 'SI' ? 'SI' : 'SO');
      setRefundDocInput(String(v.refund_source_doc_no));
      setRefundDocNo(String(v.refund_source_doc_no));
    }
    const cur = typeof v.currency === 'string' ? v.currency : null;
    if (cur && cur !== 'MYR') {
      setCurrencyOverride(cur);
      const rate = v.exchange_rate == null ? '' : String(v.exchange_rate);
      if (rate) { setExchangeRate(rate); setRateSource('rate'); }
    }
    const copied = copyQ.data.lines
      .map((l) => ({
        ...newLine(),
        description: String((l as Record<string, unknown>).description ?? ''),
        amountSen: Number((l as Record<string, unknown>).amount_sen ?? 0),
        debitAccountCode: String((l as Record<string, unknown>).debit_account_code ?? ''),
        projectId: ((l as Record<string, unknown>).project_id as number | null | undefined) ?? null,
      }));
    if (copied.length > 0) setLines(copied);
    setScanNote(`Copied from ${String(v.pv_number ?? 'voucher')} — new number, today's date, approvals restart; nothing is applied to bills yet.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copyFrom, copyQ.data]);

  /* ── Answering a payment request (申请付款, owner 2026-09-30) ─────────────
     ?fromRequest=<id> fills the payee, one line for what was asked — the
     purpose as its description, the event on it and on the header — the purpose
     in the Description and the bank it asks for in the bank fields. Saving sends
     paymentRequestId: the server claims the request for this voucher and
     copies its bill across (backend lib/payment-request.ts). */
  const fromRequest = searchParams.get('fromRequest');
  const requestQ = usePaymentRequest(fromRequest);
  const requestApplied = useRef(kept != null);
  useEffect(() => {
    const r = requestQ.data?.request;
    if (!fromRequest || requestApplied.current || !r) return;
    requestApplied.current = true;
    setPayeeName(r.payee_name);
    /* What the money is for, and the requester's note (owner 2026-10-02: 多一个第五给他们写note);
       the request's number is the voucher's Purpose, its bank the bank fields (owner 2026-11-08). */
    setNotes(`${r.purpose}${r.note ? ` · ${r.note}` : ''}`);
    setPayTo(payToOf(r));
    /* A refund request (owner 2026-10-14): the Customer Refund on its own order —
       the order named and fixed, the amount asked, the customer's bank in the
       bank fields; there is no bill to read. */
    if (isRefund) {
      const doc = r.refund_source_doc_no ?? '';
      setRefundType('SO');
      setRefundDocInput(doc);
      setRefundDocNo(doc);
      setRefundAmountSen(r.amount_sen);
      setScanNote(`Answering ${r.request_no} from ${r.requested_by_name ?? 'the requester'} — a refund of ${fmtRm(r.amount_sen)} on ${doc}. Pay it into the customer's bank below.`);
      return;
    }
    if (isAp) {
      setScanNote(`Answering ${r.request_no} from ${r.requested_by_name ?? 'the requester'} — paid on the bill's AP invoice; the bill stays with the invoice.`);
      return;
    }
    setDefaultEvent(r.project_id);
    takeBillPair(r.bill_no, r.bill_date);
    setLines([{ ...newLine(), description: r.purpose.slice(0, 200), amountSen: r.amount_sen, projectId: r.project_id }]);
    setScanNote(`Answering ${r.request_no} from ${r.requested_by_name ?? 'the requester'} — its bill is attached to this voucher when you save. Reading its bill…`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromRequest, requestQ.data]);
  /* ── Answering SEVERAL requests with one voucher (owner 2026-11-04: combine
     payment request 做一张pv — 不同人也可以): ?fromRequests=a,b,c — one line per
     request, the payee only when they share one (pv-from-requests.ts). Their
     bills are not read here; each is attached on save. */
  const fromRequests = requestIdsOf(searchParams.get('fromRequests'));
  const manyQ = usePaymentRequestsByIds(fromRequests);
  const manyApplied = useRef(false);
  useEffect(() => {
    if (manyApplied.current || !manyQ.requests || isAp || isRefund) return;
    manyApplied.current = true;
    const pre = prefillFromRequests(manyQ.requests);
    setPayeeName(pre.payeeName);
    setNotes(pre.notes);
    setPayTo(pre.payTo);
    /* Each line's account from the payee's past bills, as one request's lines get
       (owner 2026-12-18: merge 两张 request 去一张 PV 时，它的 account 不会带过去);
       with different payees, once Finance types the payee. */
    const drafts = pre.lines.map((l) => ({ ...newLine(), ...l }));
    setLines(drafts);
    accountSuggest.filled(drafts.map((l) => l.rid));
    setScanNote(`Answering ${manyQ.requests.length} payment requests, ${fmtRm(pre.totalSen)} in all — one line each; every request's bill is attached to this voucher when you save.${pre.payeeName ? '' : ' They name different payees: type the payee yourself.'}${pre.banksDiffer ? ' They name different banks: type the bank yourself.' : ''} Each line's account follows the payee's past bills where they show one — check every line.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manyQ.requests]);

  /* …and its bill is READ on opening (owner 2026-09-30, 6.2 — the server reads
     the request's own files): the bill's lines replace the one asked for, each
     on the request's event, under the account this vendor was last paid from;
     the bill's number and date join the notes; a total that differs from the
     amount asked is said out loud. The payee stays the one the requester named. */
  const extractRequest = useExtractRequestBill((stage) => {
    const r = requestQ.data?.request;
    if (r) setScanNote(`Answering ${r.request_no} from ${r.requested_by_name ?? 'the requester'} — its bill is attached to this voucher when you save. ${aiReadStageNote(stage, 'its bill')}`);
  });
  const requestRead = useRef(false);
  useEffect(() => {
    const r = requestQ.data?.request;
    if (!fromRequest || isAp || isRefund || requestRead.current || !r) return;
    requestRead.current = true;
    const who = r.requested_by_name ?? 'the requester';
    const asked = `Answering ${r.request_no} from ${who} — its bill is attached to this voucher when you save.`;
    void (async () => {
      let bill: ExtractedBill | undefined;
      try {
        bill = (await extractRequest.mutateAsync(fromRequest)).bills.at(0);
      } catch (e) {
        setScanNote(`${asked} Its bill could not be read (${e instanceof Error ? e.message : 'the reader failed'}).`);
        return;
      }
      if (!bill) { setScanNote(`${asked} It carries no bill to read.`); return; }
      if (!bill.ok) { setScanNote(`${asked} Its bill could not be read (${bill.reason}).`); return; }
      const ex = bill.extraction;
      setPrintedName(ex.vendorName?.trim() || null);
      const account = bill.memory?.debitAccountCode ?? '';
      const read = ex.lines
        .filter((l) => l.amountSen != null && l.amountSen > 0)
        .map((l) => ({ ...newLine(), description: upperFill(l.description) ?? '', amountSen: l.amountSen!, debitAccountCode: account, projectId: r.project_id }));
      if (read.length > 0) { setLines(read); accountSuggest.filled(read.map((l) => l.rid)); }
      else if (account) setLines((prev) => prev.map((l) => ({ ...l, debitAccountCode: l.debitAccountCode || account })));
      /* The bill's number and date go to their own fields, not the Remark (owner 2026-11-09). */
      takeBillPair(ex.invoiceNumber, ex.invoiceDate);
      takeProvisional(ex.documentKind);
      if (r.project_id == null) setEventSuggestions(bill.eventSuggestions ?? []);
      setScanNote([
        asked,
        'Its bill was read — check every figure before saving.',
        ex.totalSen != null && ex.totalSen !== r.amount_sen ? `The bill reads ${fmtSen(ex.totalSen)} but ${who} asked for ${fmtSen(r.amount_sen)} — check which is right.` : null,
        account ? `Accounts filled from your past ${bill.memory?.payeeName ?? 'same-vendor'} bills — check each line.` : null,
        ex.totalSen == null ? 'The TOTAL was not readable — check the amount yourself.' : null,
      ].filter(Boolean).join(' '));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromRequest, requestQ.data]);

  const supplierRow = useMemo(() => (suppliersQ.data ?? []).find((s) => s.id === supplierId) ?? null, [suppliersQ.data, supplierId]);
  const supplierDetailQ = useSupplierDetail(supplierId || null);
  const supplierDetail  = supplierDetailQ.data?.supplier ?? null;
  useEffect(() => {
    if (!supplierRow) return;
    setPayeeName((prev) => prev.trim() ? prev : supplierRow.name);
  }, [supplierRow]);
  /* The supplier's bank fills the bank fields, which the voucher prints under PAY
     TO (owner 2026-10-02, A3a: 付款时自动带出来; 2026-11-08: fields of their own,
     no longer in the notes). Only while they are empty, or still hold the last
     supplier's bank — what Finance typed stays. */
  const lastSupplierPayTo = useRef<PayTo>(NO_PAY_TO);
  useEffect(() => {
    if (!isAp) return;
    const next = payToOf(supplierDetail);
    setPayTo((prev) => (!isBlankPayTo(prev) && !samePayTo(prev, lastSupplierPayTo.current)) || samePayTo(prev, next) ? prev : next);
    lastSupplierPayTo.current = next;
  }, [isAp, supplierDetail]);

  const currency  = (currencyOverride ?? supplierDetail?.currency ?? supplierRow?.currency ?? 'MYR').toUpperCase();
  const isForeign = currency !== 'MYR';
  const currenciesQ = useActiveCurrencies();
  useEffect(() => {
    if (!isForeign) { setExchangeRate('1'); setRateSource('auto'); setMyrPaidSen(null); return; }
    if (rateSource !== 'auto') return;
    setExchangeRate(String(rateFor(currenciesQ.data, currency)));
  }, [isForeign, currency, currenciesQ.data, rateSource]);

  const setLine  = (rid: string, patch: Partial<DraftLine>) =>
    setLines((prev) => prev.map((l) => (l.rid === rid ? { ...l, ...patch } : l)));
  const dropLine = (rid: string) => setLines((prev) => (prev.length <= 1 ? prev : prev.filter((l) => l.rid !== rid)));
  const addLine  = () => setLines((prev) => [...prev, { ...newLine(), projectId: defaultEvent }]);
  /* Insert adds a line and LANDS on its account (owner 2026-09-06: 按 Ins 直接
     加然后直接跳到那一行去输入资料 — the AP invoice's manners, here too);
     Enter on an amount hops to the next line's account, adding one when
     there is none. The landing happens after React has drawn the card. */
  const [landOn, setLandOn] = useState<string | null>(null);
  useEffect(() => {
    if (landOn == null) return;
    document.querySelector<HTMLInputElement>(`[data-line="${landOn}"] input[role="combobox"]`)?.focus();
    setLandOn(null);
  }, [landOn, lines]);
  const addLineAndLand = () => {
    const l = { ...newLine(), projectId: defaultEvent };
    setLines((prev) => [...prev, l]);
    setLandOn(l.rid);
  };
  const hopFrom = (rid: string) => {
    const next = lines.at(lines.findIndex((l) => l.rid === rid) + 1);
    if (next) setLandOn(next.rid); else addLineAndLand();
  };

  const linesTotalSen = useMemo(() => lines.reduce((s, l) => s + l.amountSen, 0), [lines]);


  const applyToPi = isAp && !!supplierId;
  const piListQ = useSupplierOpenPurchaseInvoices(applyToPi ? supplierId : null);
  /* What other UNPOSTED vouchers already applied (docs/bugs/0653): an invoice
     with nothing left is not offered; a partly reserved one offers only what
     remains. paid_sen alone moves at Approve and would offer the same bill twice. */
  const reservationsQ = usePvReservations(applyToPi ? supplierId : null);
  const reserved = reservationsQ.data ?? NO_RESERVATIONS;
  const outstandingPiRows = useMemo(() => {
    if (!applyToPi) return [] as Array<Record<string, any>>;
    return ((piListQ.data?.purchaseInvoices ?? []) as Array<Record<string, any>>).filter((r) => {
      const sid = String(r.supplier_id ?? r.supplier?.id ?? '');
      if (sid !== supplierId) return false;
      const st = String(r.status ?? '').toUpperCase();
      if (st !== 'POSTED' && st !== 'PARTIALLY_PAID') return false;
      const outstanding = Number(r.total_sen ?? 0) - Number(r.paid_sen ?? 0) - (reserved.byPi[String(r.id ?? '')] ?? 0);
      return outstanding > 0;
    }).sort((a, b) => String(a.invoice_date ?? '').localeCompare(String(b.invoice_date ?? '')));
  }, [applyToPi, piListQ.data, supplierId, reserved]);

  const [allocAmounts, setAllocAmounts] = useState<Record<string, number>>(kept?.allocAmounts ?? {});
  const [advanceSen, setAdvanceSen] = useState<number>(kept?.advanceSen ?? 0);
  const amountsFor = useRef(supplierId);
  useEffect(() => {
    if (amountsFor.current === supplierId) return;
    amountsFor.current = supplierId;
    setAllocAmounts({});
    setAdvanceSen(0);
  }, [supplierId]);
  const piParam = isAp ? searchParams.get('pi') : null;
  const amountParam = (() => { const n = Number(searchParams.get('amount')); return Number.isInteger(n) && n > 0 ? n : null; })();
  const piTicked = useRef(kept != null);
  useEffect(() => {
    if (!piParam || piTicked.current) return;
    const row = outstandingPiRows.find((r) => String(r.id ?? '') === piParam);
    if (!row) return;
    piTicked.current = true;
    const owed = Number(row.total_sen ?? 0) - Number(row.paid_sen ?? 0) - (reserved.byPi[piParam] ?? 0);
    setAllocAmounts((prev) => ({ ...prev, [piParam]: amountParam != null ? Math.min(amountParam, owed) : owed }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [piParam, outstandingPiRows, reserved]);

  /* The supplier's open AP INVOICES (non-stock bills) list beside the PIs —
     the owner's 我想要两个都看到 — same tick, same partial, same clamp. */
  const apListQ = useApInvoices('API');
  const outstandingApiRows = useMemo(() => {
    if (!applyToPi) return [];
    return (apListQ.data?.rows ?? []).filter((r) =>
      String(r.supplierId ?? '') === supplierId
      && (r.status === 'POSTED' || r.status === 'PARTIALLY_PAID')
      && r.outstandingSen - (reserved.byApInvoice[r.id] ?? 0) > 0);
  }, [applyToPi, apListQ.data, supplierId, reserved]);
  useEffect(() => {
    if (!piParam || piTicked.current) return;
    const row = outstandingApiRows.find((r) => r.id === piParam);
    if (!row) return;
    piTicked.current = true;
    const owed = row.outstandingSen - (reserved.byApInvoice[piParam] ?? 0);
    setAllocAmounts((prev) => ({ ...prev, [piParam]: amountParam != null ? Math.min(amountParam, owed) : owed }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [piParam, outstandingApiRows, reserved]);

  const billsNotRead = [piListQ, apListQ].filter((q) => q.isError && !q.data);

  const allocations: PiAlloc[] = useMemo(() => {
    const fromPis: PiAlloc[] = outstandingPiRows.map((r) => {
      const piId = String(r.id ?? '');
      const outstanding = Number(r.total_sen ?? 0) - Number(r.paid_sen ?? 0) - (reserved.byPi[piId] ?? 0);
      const amountSen = Math.max(0, Math.min(allocAmounts[piId] ?? 0, outstanding));
      return {
        piId,
        kind:               'PI' as const,
        invoiceNumber:      String(r.invoice_number ?? piId),
        supplierInvoiceRef: (r.supplier_invoice_ref ?? null) as string | null,
        invoiceDate:        (r.invoice_date ?? null) as string | null,
        totalSen:           Number(r.total_sen ?? 0),
        outstandingSen:   outstanding,
        amountSen,
      };
    });
    const fromApis: PiAlloc[] = outstandingApiRows.map((r) => {
      const left = r.outstandingSen - (reserved.byApInvoice[r.id] ?? 0);
      return {
        piId: r.id,
        kind: 'API' as const,
        invoiceNumber: r.invoiceNumber,
        supplierInvoiceRef: r.supplierInvoiceRef,
        invoiceDate: r.invoiceDate,
        totalSen: r.totalSen,
        outstandingSen: left,
        amountSen: Math.max(0, Math.min(allocAmounts[r.id] ?? 0, left)),
      };
    });
    return [...fromPis, ...fromApis].sort((a, b) => String(a.invoiceDate ?? '').localeCompare(String(b.invoiceDate ?? '')));
  }, [outstandingPiRows, outstandingApiRows, allocAmounts, reserved]);

  const allocatedSen = useMemo(() => allocations.reduce((s, a) => s + a.amountSen, 0), [allocations]);

  /* 预付 — pay AHEAD of any invoice (owner, 2026-08-30: 也可以advance payment
     先). Typed under the PI table; it rides the same voucher, the same auto
     AP debit, and on post the server records it as this supplier's advance. */
  const advancesQ = useSupplierAdvances(isAp && supplierId ? supplierId : null);
  const existingAdvanceSen = advancesQ.data?.totalRemainingSen ?? 0;

  const totalSen = isRefund ? (refundAmountSen ?? 0) : isAp ? allocatedSen + advanceSen : linesTotalSen;

  const hasBills = allocations.length > 0;
  useEffect(() => {
    if (!isAp || keepId != null || !hasBills) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set(AP_DRAFT_PARAM, crypto.randomUUID());
      return next;
    }, { replace: true });
  }, [isAp, keepId, hasBills, setSearchParams]);
  useReturnScroll(hasBills);
  const onOpenBill = () => {
    rememberReturnScroll();
    if (!formTouched || keepId == null) return;
    const saved = keepApPaymentDraft(keepId, {
      payeeName, supplierId, creditAccountCode, voucherDate, notes, payTo, bankChargeSen, tfDueDate, tfInterestSen,
      currencyOverride: rateSource === 'auto' ? currencyOverride : currency,
      exchangeRate, rateSource, myrPaidSen, allocAmounts, advanceSen,
    });
    if (saved) allowLeave();
  };

  const derivedRate = useMemo(
    () => (isForeign ? deriveRateFromMyrPaid(myrPaidSen, totalSen) : null),
    [isForeign, myrPaidSen, totalSen],
  );
  useEffect(() => {
    if (rateSource !== 'myr' || derivedRate === null) return;
    setExchangeRate(String(derivedRate));
  }, [rateSource, derivedRate]);

  /* The AP split (owner 2026-09-03): a 405-x supplier is an OTHER CREDITOR —
     its payment debits AP_OTHER (405-0000), everyone else AP (400-0000). The
     authoritative prefix rule lives server-side (acc/rules.ts apControlRole;
     create refuses the wrong control) — this is the display mirror. */
  const apAccountCode = (supplierRow?.code.startsWith('405-')
    ? rolesQ.data?.roles.AP_OTHER
    : rolesQ.data?.roles.AP) ?? '';
  const realLines = lines.filter((l) => l.debitAccountCode && l.amountSen > 0);
  const canSave = isRefund
    ? !!refundSrc && refundSrc.eligible && !!creditAccountCode && (refundAmountSen ?? 0) > 0 && (refundAmountSen ?? 0) <= refundSrc.refundableSen
    : isAp
    ? !!payeeName.trim() && !!supplierId && !!creditAccountCode && totalSen > 0 && !!apAccountCode
    : isTransfer
      ? !!creditAccountCode && !!toAccountCode && toAccountCode !== creditAccountCode && transferSen > 0
      : !!payeeName.trim() && !!creditAccountCode && realLines.length > 0;

  const transferMode = !isAp && isTransfer;
  const showBill = !isAp && !isRefund && !transferMode;
  const billMatchesQ = useBillMatches(showBill ? billRef : '', billDate, fromRequest);
  const transferPayee = toAccount ? `Internal transfer to ${toAccount.account_code} ${toAccount.account_name}` : '';
  const prepareAfter = useRef(false);
  const onSave = async () => {
    if (isRefund) {
      if (!refundSrc) { setDialog({ title: 'Name the document', body: 'Type the Sales Order or Sales Invoice number this refunds, then press Enter.' }); return; }
      if (!refundSrc.eligible) { setDialog({ title: 'This document cannot be refunded', body: refundSrc.reason ?? 'Nothing to refund.' }); return; }
      if (!creditAccountCode) { setDialog({ title: 'Pick a “Paid From” account', body: 'Choose the bank / cash account the refund leaves.' }); return; }
      if ((refundAmountSen ?? 0) <= 0) { setDialog({ title: 'Enter the refund amount', body: 'How much goes back to the customer?' }); return; }
      if ((refundAmountSen ?? 0) > refundSrc.refundableSen) { setDialog({ title: 'More than was collected', body: `${refundSrc.docNo} has ${fmtRm(refundSrc.refundableSen)} left to refund.` }); return; }
    } else if (transferMode) {
      if (!creditAccountCode) { setDialog({ title: 'Pick a “Paid From” account', body: 'Choose the account the money leaves.' }); return; }
      if (!toAccountCode) { setDialog({ title: 'Pick the destination', body: 'Choose which of our own accounts the money goes into.' }); return; }
      if (toAccountCode === creditAccountCode) { setDialog({ title: 'Same account both sides', body: 'A transfer needs two different accounts.' }); return; }
      if (transferSen <= 0) { setDialog({ title: 'Enter the amount', body: 'How much is moving?' }); return; }
    } else {
    if (!payeeName.trim()) { setDialog({ title: 'Enter a payee', body: 'Who is this voucher paying?' }); return; }
    if (!creditAccountCode) { setDialog({ title: 'Pick a “Paid From” account', body: 'Choose the bank / cash account the money leaves.' }); return; }
    if (isAp && !supplierId) { setDialog({ title: 'Pick a supplier', body: 'An AP Payment settles a supplier — choose whose invoices this pays.' }); return; }
    if (isAp && totalSen === 0) { setDialog({ title: 'Nothing to pay yet', body: 'Tick an invoice, type a partial amount, or enter a prepay figure.' }); return; }
    if (!isAp && realLines.length === 0) { setDialog({ title: 'Add at least one line', body: 'Each line needs a debit account and an amount > 0.' }); return; }
    }

    const sendLines = isRefund
      ? []
      : transferMode
      ? [{ description: 'Internal transfer', debitAccountCode: toAccountCode, amountSen: transferSen }]
      : isAp
      ? [{
        description: [
          allocations.filter((a) => a.amountSen > 0).length > 0 ? `Settle ${allocations.filter((a) => a.amountSen > 0).length} invoice(s)` : null,
          advanceSen > 0 ? `prepay ${(advanceSen / 100).toFixed(2)}` : null,
        ].filter(Boolean).join(' + ') + ` — ${payeeName.trim()}`,
        debitAccountCode: apAccountCode, amountSen: totalSen,
      }]
      : realLines.map((l) => ({
        description:      l.description || undefined,
        debitAccountCode: l.debitAccountCode,
        amountSen:      l.amountSen,
        ...(l.projectId != null ? { projectId: l.projectId } : {}),
      }));
    const sendAllocations = applyToPi
      ? allocations.filter((a) => a.amountSen > 0).map((a) => (
        a.kind === 'API'
          ? { apInvoiceId: a.piId, amountSen: a.amountSen }
          : { piId: a.piId, amountSen: a.amountSen }))
      : [];
    try {
      const res = await create.mutateAsync({
        idempotencyKey:    idemKey,
        payeeName:         isRefund ? (refundSrc?.customer.name ?? refundSrc?.docNo ?? '') : transferMode ? transferPayee : payeeName.trim(),
        supplierId:        transferMode || isRefund ? null : (supplierId || null),
        purpose,
        ...(isRefund ? { refundSourceType: refundType, refundSourceDocNo: refundSrc?.docNo, refundAmountSen: refundAmountSen ?? 0 } : {}),
        creditAccountCode,
        voucherDate,
        notes:             notes || undefined,
        ...(transferMode ? {} : payToBody(payTo)),
        bankChargeSen,
        ...(!isRefund && !transferMode && tfDueDate ? { tfDueDate, tfInterestSen } : {}),
        currency,
        exchangeRate:      isForeign
          ? resolveFxRate(exchangeRate)
          : 1,
        lines: sendLines,
        ...(sendAllocations.length > 0 ? { allocations: sendAllocations } : {}),
        ...(fromRequest ? { paymentRequestId: fromRequest } : {}),
        ...(fromRequests.length > 0 ? { paymentRequestIds: fromRequests } : {}),
        ...(showBill ? { billRef: billRef.trim() || null, billDate: billDate || null } : {}),
        ...(showBill && printedName ? { printedName } : {}),
        ...(showBill && officialOwed ? { officialDocOwed: true, ...(officialNote.trim() ? { officialDocNote: officialNote.trim() } : {}) } : {}),
      });
      let attached = 0;
      let attachErr: string | null = null;
      for (const f of pendingFiles) {
        try {
          await uploadPvFile.mutateAsync({ pvId: res.id, file: f });
          attached += 1;
        } catch (e) {
          attachErr = e instanceof Error ? e.message : 'The file could not be uploaded.';
          break;
        }
      }
      if (attached > 0) setPendingFiles((prev) => prev.slice(attached));
      let prepareErr: string | null = null;
      if (prepareAfter.current) {
        try { await submitPv.mutateAsync(res.id); } catch (e) { prepareErr = e instanceof Error ? e.message : 'Something went wrong.'; }
      }
      allowLeave();
      dropApPaymentDraft(keepId);
      const goTo = afterCreatePath(`/scm/payment-vouchers/${res.id}`, sourceDocPath.paymentRequest(refundForRequest ? null : fromRequest));
      if (!attachErr && !prepareErr) {
        toast?.success(`${res.pvNumber} saved${prepareAfter.current ? ' and prepared' : ' as a draft'}${attached > 0 ? ` · ${attached} file(s) attached` : ''}`);
        navigate(goTo);
        return;
      }
      setDialog({
        title: `Voucher ${res.pvNumber} saved`,
        body: [
          prepareErr ? `Saved as a draft, but it was not prepared: ${prepareErr}` : 'Saved as a draft — open it to post to the GL.',
          attached > 0 ? `${attached} scanned file(s) attached.` : null,
          attachErr ? `${pendingFiles.length - attached} file(s) did not attach (${attachErr}) — add them from the voucher's Files card.` : null,
        ].filter(Boolean).join(' '),
        goTo,
        goLabel: fromRequest && !refundForRequest ? 'Back to Request' : undefined,
      });
    } catch (err) {
      setDialog({ title: 'Save failed', body: err instanceof Error ? err.message : 'Something went wrong.' });
    }
  };

  /* F3 / Ctrl+S = the Create button (owner 2026-09-08: 像 autocount 按 f3);
     onSave keeps its own sentences for what is still missing. */
  useSaveHotkey(() => { prepareAfter.current = false; void onSave(); }, !saving);
  const toast = useToastOptional();
  const submitPv = useSubmitPaymentVoucher();
  const { can: canNew } = useHouzsAuthNew();
  const mayPrepare = canNew('scm.payment_voucher.write');

  return (
    <FormTouchScope onTouch={markTouched}>
    <div className="space-y-4">
      <PageHeader back
        eyebrow="Finance · Money out"
        title={isRefund ? 'New customer refund' : isAp ? 'New AP payment' : 'New payment voucher'}
        actions={
          <div className={styles.actions}>
            {/* The pile kept while this tab lives (owner 2026-10-06): the bills not yet opened. */}
            <BackToPile target="pv" />
            <span style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>{SAVE_HOTKEY_HINT}</span>
            <Button variant="ghost" size="md" onClick={() => navigate('/scm/payment-vouchers')}>
              <X {...ICON} /> Cancel
            </Button>
            <Button variant={mayPrepare ? 'secondary' : 'primary'} size="md" onClick={() => { prepareAfter.current = false; void onSave(); }} disabled={saving || !canSave}>
              <Save {...ICON} />
              {saving && !prepareAfter.current ? 'Saving…' : 'Save draft'}
            </Button>
            {mayPrepare && (
              <Button variant="primary" size="md" onClick={() => { prepareAfter.current = true; void onSave(); }} disabled={saving || !canSave}>
                <Send {...ICON} />
                {saving && prepareAfter.current ? 'Saving…' : 'Save & prepare'}
              </Button>
            )}
          </div>
        }
      />

      <section className={styles.card}>
        <div className={styles.cardHeader}><h2 className={styles.cardTitle}>Details</h2></div>
        <div className={styles.cardBody}>
          {!isAp && !isRefund && (
            <div style={{ display: 'flex', gap: 8, marginBottom: 'var(--space-3)' }}>
              {/* 付给供应商/其他 vs 内部转账 (item 10) — same paper, same chain. */}
              <Button variant={!isTransfer ? 'primary' : 'secondary'} onClick={() => setIsTransfer(false)}>Payment</Button>
              <Button variant={isTransfer ? 'primary' : 'secondary'} onClick={() => setIsTransfer(true)}>Internal transfer</Button>
            </div>
          )}
          <div className={styles.formGrid2}>
            {transferMode ? (
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Into which of our accounts *</span>
                <select value={toAccountCode} onChange={(e) => setToAccountCode(e.target.value)} className={styles.fieldInput}>
                  <option value="">— which of our accounts receives it —</option>
                  {moneyAccounts.filter((a) => a.account_code !== creditAccountCode).map((a) => (
                    <option key={a.account_code} value={a.account_code}>{a.account_code} · {a.account_name}</option>
                  ))}
                </select>
              </label>
            ) : isRefund ? (
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Customer</span>
              <input type="text" readOnly aria-label="Customer" value={refundSrc ? `${refundSrc.customer.name ?? '—'}${refundSrc.customer.phone ? ` · ${refundSrc.customer.phone}` : ''}` : ''}
                placeholder="— from the document below —" className={styles.fieldInput} style={{ background: 'var(--c-cream)' }} />
            </label>
            ) : (
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Pay to *</span>
              <input data-upper type="text" value={payeeName} onChange={(e) => setPayeeName(e.target.value)}
                placeholder="Payee, e.g. TENAGA NASIONAL BERHAD" className={styles.fieldInput} required />
            </label>
            )}
            <label className={styles.field}>
              <span className={styles.fieldLabel}>PV #</span>
              <input type="text" readOnly value="(assigned on Save)" className={styles.fieldInput}
                style={{ background: 'var(--c-cream)', color: 'var(--fg-muted)' }} />
            </label>

            {isAp && (
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Supplier *</span>
                <SearchCombo
                  options={sortByText(suppliersQ.data ?? []).map((s) => ({ value: s.id, label: `${s.code} · ${s.name}` }))}
                  value={supplierId}
                  onChange={setSupplierId}
                  className={styles.fieldInput}
                  placeholder={suppliersQ.isLoading ? 'Loading suppliers…' : 'Type to find the supplier this pays'}
                />
                <SupplierFinanceReminder supplierId={supplierId} />
                <SupplierPayTo supplierId={supplierId} />
              </label>
            )}
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Voucher date *</span>
              <DateField fullWidth value={voucherDate} onChange={(iso) => setVoucherDate(iso)} className={styles.fieldInput} />
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>Pay from *</span>
              <AccountSelect
                accounts={moneyAccounts}
                value={creditAccountCode}
                onChange={setCreditAccountCode}
                className={styles.fieldInput}
                placeholder={accountsQ.isLoading ? 'Loading accounts…' : '— Bank / cash —'}
              />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Bank charges (MYR, not in the total)</span>
              <MoneyInput bare valueSen={bankChargeSen} aria-label="Bank charges"
                onCommit={(sen) => setBankChargeSen(Math.max(0, sen ?? 0))}
                inputClassName={styles.fieldInput} selectOnFocus />
            </label>
            {!isRefund && !transferMode && (
              <label className={styles.field}>
                {/* The day the bank is repaid, when paid with trade finance (owner 2026-12-17: 做 Payment 的时候可以放 Due Date). */}
                <span className={styles.fieldLabel}>Trade finance due date (only if paid with trade finance)</span>
                <DateField fullWidth value={tfDueDate} onChange={(iso) => setTfDueDate(iso)} min={voucherDate || undefined}
                  className={styles.fieldInput} aria-label="Trade finance due date" />
              </label>
            )}
            {!isRefund && !transferMode && tfDueDate !== '' && (
              <label className={styles.field}>
                {/* Repaid with the principal on that day, as on the bank's notice (owner 2026-12-18: 照银行单打; 重要的是利息罢了). */}
                <span className={styles.fieldLabel}>Trade finance interest (MYR, repaid on the due date)</span>
                <MoneyInput bare allowBlank valueSen={tfInterestSen} aria-label="Trade finance interest"
                  onCommit={setTfInterestSen} inputClassName={styles.fieldInput} selectOnFocus />
              </label>
            )}
            <label className={styles.field}>
              {/* The Remark (owner 2026-11-09): the Description is what the lines say is paid for. */}
              <span className={styles.fieldLabel}>Remark</span>
              <textarea data-upper value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="A note beside this payment (optional)" aria-label="Voucher remark"
                className={styles.fieldInput} rows={2} style={{ resize: 'vertical', minHeight: 60 }} />
            </label>
            {!transferMode && <PvPayToFields value={payTo} onChange={setPayTo} />}
            {showBill && (
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Bill no. (the supplier's own)</span>
                <input type="text" value={billRef} onChange={(e) => setBillRef(e.target.value)} aria-label="Bill no."
                  placeholder="Filled when the bill is read" className={styles.fieldInput} />
              </label>
            )}
            {showBill && (
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Bill date</span>
                <DateField fullWidth value={billDate} onChange={(iso) => setBillDate(iso)} className={styles.fieldInput} aria-label="Bill date" />
              </label>
            )}
            {showBill && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-12)', color: 'var(--fg-muted)', alignSelf: 'end' }}>
                <input type="checkbox" checked={officialOwed} onChange={(e) => setOfficialOwed(e.target.checked)} aria-label="Official invoice owed" />
                Proforma / quotation — official invoice owed
              </label>
            )}
            {showBill && officialOwed && (
              <label className={styles.field} style={{ gridColumn: '1 / -1' }}>
                <span className={styles.fieldLabel}>Remark — what to follow up (optional)</span>
                <input data-upper className={styles.fieldInput} value={officialNote} onChange={(e) => setOfficialNote(e.target.value)} maxLength={500}
                  aria-label="Official invoice remark" placeholder="e.g. Proforma only — ask MITEC for the tax invoice" />
              </label>
            )}
            {showBill && (billMatchesQ.data?.matches.length ?? 0) > 0 && (
              <div style={{ gridColumn: '1 / -1' }}><BillMatchesNote matches={billMatchesQ.data?.matches} /></div>
            )}

            {!isRefund && <CurrencySelect
              currency={currency}
              onCurrencyChange={setCurrencyOverride}
              exchangeRate={exchangeRate}
              onRateChange={(v) => { setRateSource('rate'); setMyrPaidSen(null); setExchangeRate(v); }}
              rateHint={<>≈ {fmtRm(Math.round(totalSen * resolveFxRate(exchangeRate)), 'MYR')} posted to GL</>}
              styles={styles}
            />}

            {isForeign && (
              <label className={styles.field}>
                <span className={styles.fieldLabel}>MYR actually paid (optional)</span>
                <MoneyInput bare valueSen={myrPaidSen ?? 0}
                  onCommit={(sen) => {
                    const v = sen ?? 0;
                    if (v > 0) { setMyrPaidSen(v); setRateSource('myr'); }
                    else { setMyrPaidSen(null); setRateSource('auto'); }
                  }}
                  inputClassName={styles.fieldInput} selectOnFocus />
                <span style={{ fontSize: 'var(--fs-11)', color: 'var(--fg-muted)', marginTop: 2 }}>
                  {derivedRate !== null
                    ? <>Derived rate {derivedRate} MYR per 1 {currency} — the invoice you knock off will adopt it</>
                    : <>What actually left the bank for this {currency} payment. The rate is worked out from it.</>}
                </span>
              </label>
            )}
          </div>
        </div>
      </section>

      {transferMode && (
        <section className={styles.card}>
          <div className={styles.cardHeader}><h2 className={styles.cardTitle}>Amount</h2></div>
          <div className={styles.cardBody}>
            <label className={styles.field} style={{ maxWidth: 260 }}>
              <span className={styles.fieldLabel}>Amount (RM) *</span>
              <input type="number" min="0" step="0.01" value={transferAmount}
                onChange={(e) => setTransferAmount(e.target.value)} className={styles.fieldInput}
                placeholder="0.00" aria-label="Transfer amount" />
            </label>
            <div style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>
              Posts at approval · Dr {toAccountCode || 'the receiving account'} · Cr {creditAccountCode || 'Pay from'}. Same paper and the same approval chain as a payment; the money moves between our own accounts when it is approved.
            </div>
          </div>
        </section>
      )}
      {isRefund && (
        <section className={styles.card}>
          <div className={styles.cardHeader}>
            <h2 className={styles.cardTitle}>Refunds</h2>
            <span style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>
              {refundSrc ? `${fmtRm(refundSrc.refundableSen)} refundable` : 'The order comes first — name the order or the cancelled invoice'}
            </span>
          </div>
          <div className={styles.cardBody} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            {/* Answering a refund request (owner 2026-10-14): which, and for whom. */}
            {refundForRequest && scanNote && (
              <p style={{ color: 'var(--c-orange)', fontSize: 'var(--fs-13)' }}>{scanNote}</p>
            )}
            <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button variant={refundType === 'SO' ? 'primary' : 'secondary'} disabled={!!refundForRequest} onClick={() => { setRefundType('SO'); setRefundDocNo(''); }}>Sales Order</Button>
                <Button variant={refundType === 'SI' ? 'primary' : 'secondary'} disabled={!!refundForRequest} onClick={() => { setRefundType('SI'); setRefundDocNo(''); }}>Sales Invoice</Button>
              </div>
              <label className={styles.field} style={{ flex: '1 1 260px' }}>
                <span className={styles.fieldLabel}>{refundType === 'SO' ? 'Sales Order no. *' : 'Sales Invoice no. *'}</span>
                <input type="text" value={refundDocInput} aria-label="Refunded document" readOnly={!!refundForRequest}
                  onChange={(e) => setRefundDocInput(e.target.value)}
                  onBlur={() => setRefundDocNo(refundDocInput.trim())}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setRefundDocNo(refundDocInput.trim()); } }}
                  placeholder={refundType === 'SO' ? 'e.g. 2990-SO-2607-001' : 'e.g. HC-SI-2607-001'} className={styles.fieldInput} />
              </label>
            </div>
            {refundQ.isLoading && refundDocNo && <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-13)' }}>Reading {refundDocNo}…</p>}
            {refundError && <p style={{ color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))', fontSize: 'var(--fs-13)' }}>{refundError}</p>}
            {refundSrc && (
              <>
                {!refundSrc.eligible && (
                  <p style={{ color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))', fontSize: 'var(--fs-13)', fontWeight: 600 }}>{refundSrc.reason}</p>
                )}
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-13)' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: 'var(--fg-muted)', fontSize: 'var(--fs-11)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                      <th style={{ padding: '6px 8px' }}>Paid on</th>
                      <th style={{ padding: '6px 8px' }}>Method</th>
                      <th style={{ padding: '6px 8px' }}>Bank</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>Amount</th>
                      <th style={{ padding: '6px 8px' }}>In the ledger</th>
                    </tr>
                  </thead>
                  <tbody>
                    {refundSrc.payments.length === 0 && (
                      <tr><td colSpan={5} style={{ padding: '6px 8px', color: 'var(--fg-muted)' }}>No payment recorded on {refundSrc.docNo}.</td></tr>
                    )}
                    {refundSrc.payments.map((p) => (
                      <tr key={p.id} style={{ borderTop: '1px solid var(--line)', color: p.booked ? 'inherit' : 'var(--fg-muted)' }}>
                        <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>{fmtDate(p.paidOn)}</td>
                        <td style={{ padding: '6px 8px' }}>{p.method}</td>
                        <td style={{ padding: '6px 8px' }}>{p.provider ?? '—'}</td>
                        <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmtRm(p.amountSen)}</td>
                        <td style={{ padding: '6px 8px' }}>{p.booked ? '✓ booked' : p.method === 'imported' ? (refundSrc.type === 'SO' ? 'from AutoCount — counts' : 'AutoCount era') : 'not booked'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', fontSize: 'var(--fs-13)', borderTop: '1px solid var(--line)', paddingTop: 'var(--space-3)' }}>
                  <span>Paid <b style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtRm(refundSrc.bookedSen)}</b>{(refundSrc.importedSen ?? 0) > 0 ? <span style={{ color: 'var(--fg-muted)' }}> (incl. {fmtRm(refundSrc.importedSen ?? 0)} from AutoCount)</span> : null}</span>
                  <span>Already on refund vouchers <b style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtRm(refundSrc.refundedSen)}</b>
                    {refundSrc.refunds.map((r) => <span key={r.id}> · <a href={`/scm/payment-vouchers/${r.id}`} style={{ color: 'var(--c-orange)' }}>{r.pvNumber}</a></span>)}
                  </span>
                  {/* Other refund requests still waiting hold their money (owner 2026-10-14). */}
                  {(refundSrc.requestedSen ?? 0) > 0 && (
                    <span>Waiting on {refundForRequest ? 'other ' : ''}refund requests <b style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtRm(refundSrc.requestedSen ?? 0)}</b></span>
                  )}
                  <span>Refundable <b style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtRm(refundSrc.refundableSen)}</b></span>
                </div>
                {/* The deposit-invoice half (docs/bugs/0860): said before the
                    voucher is raised, because a credit note is a document the
                    customer may hold. */}
                {refundSrc.deposits != null && refundSrc.deposits.count > 0 && (
                  <p style={{ fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>
                    {refundSrc.deposits.count} deposit invoice{refundSrc.deposits.count === 1 ? '' : 's'} standing for {fmtRm(refundSrc.deposits.standingSen)} —
                    when this refund is approved, a credit note is raised against them for the amount refunded (oldest first), so the
                    sale the deposit invoice booked is taken back with the money. A part refund leaves the rest standing.
                  </p>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                  <b style={{ fontSize: 'var(--fs-13)' }}>Refund amount (MYR)</b>
                  <label style={{ width: 180 }}>
                    <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Refund amount</span>
                    <MoneyInput bare valueSen={refundAmountSen ?? 0} aria-label="Refund amount"
                      onCommit={(sen) => setRefundAmountSen(Math.max(0, sen ?? 0))}
                      inputClassName={styles.fieldInput} selectOnFocus disabled={!refundSrc.eligible} />
                  </label>
                  <span style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>
                    Books: Dr {rolesQ.data?.roles.AR ?? '300-0000'} Trade Debtors ({refundSrc.customer.name ?? refundSrc.docNo}) {fmtRm(refundAmountSen ?? 0)} · Cr {creditAccountCode || 'Paid From'} {fmtRm(refundAmountSen ?? 0)}
                  </span>
                </div>
              </>
            )}
          </div>
        </section>
      )}
      {!isAp && !transferMode && !isRefund && (
      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Lines</h2>
          <label style={{ fontSize: 'var(--fs-12)', color: 'var(--c-orange)', cursor: 'pointer', fontWeight: 600 }}>
            📷 Scan bill
            <input type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf"
              aria-label="Scan bill files"
              style={{ display: 'none' }}
              onChange={(e) => { void onScanFiles(e.target.files); e.target.value = ''; }} />
          </label>
          <span style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>
            {lines.length} line{lines.length === 1 ? '' : 's'} · total {fmtRm(totalSen)}
          </span>
        </div>
        <div className={styles.cardBody} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {scanNote && (
            <div style={{ fontSize: 'var(--fs-12)', color: extract.isPending ? 'var(--fg-muted)' : 'var(--c-orange)' }}>{scanNote}</div>
          )}
          {pendingFiles.length > 0 && (
            <div style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>
              {pendingFiles.length} scanned file(s) will be attached to this voucher on save:{' '}
              {pendingFiles.map((f) => f.name).join(', ')}
            </div>
          )}
          {/* The event these lines are for (owner 2026-09-30, 5a) — the header
              default: picking one here sets every line and each new line; a
              line can still name its own below. */}
          <label className={styles.field} style={{ maxWidth: 640 }}>
            <span className={styles.fieldLabel}>Event (all lines)</span>
            <EventSelect value={defaultEvent} around={voucherDate} className={styles.fieldInput} aria-label="Event for all lines"
              onChange={(v) => { setDefaultEvent(v); setLines((prev) => prev.map((x) => ({ ...x, projectId: v }))); }} />
          </label>
          <EventSuggestions suggestions={eventSuggestions} current={defaultEvent}
            onUse={(id) => { setDefaultEvent(id); setLines((prev) => prev.map((x) => ({ ...x, projectId: id }))); }} />
          {lines.map((l, idx) => (
            <div data-grid-row key={l.rid} data-line={l.rid}
              onKeyDown={(e) => { if (e.key === 'Insert') { e.preventDefault(); addLineAndLand(); } }}
              style={{
                background: 'var(--c-paper)', border: '1px solid var(--line)',
                borderRadius: 'var(--radius-lg)', padding: 'var(--space-4)',
                display: 'flex', flexDirection: 'column', gap: 'var(--space-3)',
              }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-3)' }}>
                <span style={{ fontFamily: 'var(--font-button)', fontSize: 'var(--fs-12)', fontWeight: 700, letterSpacing: '0.10em', color: 'var(--fg-muted)' }}>LINE {idx + 1}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                  <span className={styles.previewPrice}>{fmtRm(l.amountSen)}</span>
                  {lines.length > 1 && (
                    <button type="button" onClick={() => dropLine(l.rid)} title="Remove line"
                      style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))', padding: 4, display: 'inline-flex' }}>
                      <Trash2 {...SM_ICON} />
                    </button>
                  )}
                </div>
              </div>

              {/* The owner's typing order (2026-09-08: 先 account, 再 description,
                  再 amount) — the same order the AP invoice and Other Debtor
                  bill already keep; Tab follows the DOM. */}
              <div className={styles.formGrid2}>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>Account (debit) *</span>
                  <AccountSelect
                    accounts={accounts}
                    value={l.debitAccountCode}
                    onChange={(v) => { accountSuggest.picked(l.rid); setLine(l.rid, { debitAccountCode: v }); }}
                    className={styles.fieldInput}
                    placeholder={accountsQ.isLoading ? 'Loading accounts…' : '— Expense / charge account —'}
                  />
                </label>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>Description</span>
                  <input data-upper type="text" value={l.description} onChange={(e) => setLine(l.rid, { description: e.target.value })}
                    placeholder="e.g. Sea freight — Shenzhen → Klang" className={styles.fieldInput} />
                </label>
              </div>

              <div className={styles.formGrid4} style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>Amount ({currency === 'MYR' ? 'RM' : currency})</span>
                  <MoneyInput bare valueSen={l.amountSen} aria-label={`line ${idx + 1} amount`}
                    onCommit={(sen) => setLine(l.rid, { amountSen: sen ?? 0 })}
                    onKeyDown={(e) => { if (e.key === 'Enter') hopFrom(l.rid); }}
                    inputClassName={styles.fieldInput} selectOnFocus />
                </label>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>Event</span>
                  <EventSelect value={l.projectId} around={voucherDate} className={styles.fieldInput} aria-label={`line ${idx + 1} event`}
                    onChange={(v) => setLine(l.rid, { projectId: v })} />
                </label>
              </div>
            </div>
          ))}

          <AddLineButton variant="block" onClick={addLine} />
        </div>
      </section>
      )}

      {isAp && (
        <section className={styles.card}>
          <div className={styles.cardHeader}>
            <h2 className={styles.cardTitle}>Outstanding bills</h2>
            <span style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>
              {applyToPi
                ? `Applying ${fmtRm(allocatedSen)}`
                : 'Pick the supplier above'}
            </span>
          </div>
          <div className={styles.cardBody} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            {!applyToPi ? (
              <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-13)' }}>
                Pick the supplier above to list their outstanding bills.
              </p>
            ) : piListQ.isLoading || (apListQ.isLoading && allocations.length === 0) ? (
              <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-13)' }}>Reading outstanding bills…</p>
            ) : (
              <>
                {/* No open invoice is NOT a dead end: the prepay box below
                    still books the money as this supplier's advance. It used
                    to hide behind this empty-list sentence — exactly when a
                    prepay is the whole point (owner 2026-09-06: AP payment 时
                    如何 advance pay). */}
                {allocations.length === 0 && billsNotRead.length > 0 ? (
                  <LoadFailed text="Couldn't load this supplier's bills. There may be bills to pay." onRetry={() => { for (const q of billsNotRead) void q.refetch(); }} className="text-[13px]" />
                ) : allocations.length === 0 ? (
                  <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-13)' }}>No outstanding bill from this supplier. A prepay below still books as their advance.</p>
                ) : (
                <>
                <p style={{ margin: 0, color: 'var(--fg-muted)', fontSize: 'var(--fs-12)' }}>Tick what this payment settles. Type a smaller amount to pay a bill in part.</p>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-13)' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: 'var(--fg-muted)', fontSize: 'var(--fs-11)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                      <th style={{ padding: '6px 8px', width: 34 }} aria-label="Pay in full" />
                      <th style={{ padding: '6px 8px' }}>Bill</th>
                      <th style={{ padding: '6px 8px' }}>Date</th>
                      <th style={{ padding: '6px 8px' }}>Supplier ref</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>Amount</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>Outstanding</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>Apply</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allocations.map((a) => (
                      <tr key={a.piId} style={{ borderTop: '1px solid var(--line)' }}>
                        <td style={{ padding: '6px 8px' }}>
                          <input
                            type="checkbox"
                            aria-label={`Pay ${a.invoiceNumber} in full`}
                            checked={a.amountSen === a.outstandingSen && a.outstandingSen > 0}
                            onChange={(e) => {
                              const v = e.target.checked ? a.outstandingSen : 0;
                              setAllocAmounts((prev) => ({ ...prev, [a.piId]: v }));
                            }}
                            style={{ width: 16, height: 16, accentColor: 'var(--c-orange)' }}
                          />
                        </td>
                        <td style={{ padding: '6px 8px', fontVariantNumeric: 'tabular-nums' }}>
                          <FinanceDocLink to={financeDocHref(a.kind, a.piId)} onOpen={onOpenBill}>{a.invoiceNumber}</FinanceDocLink>
                          {a.kind === 'API' && (
                            <span style={{ marginLeft: 6, fontSize: 'var(--fs-11)', fontFamily: 'inherit', color: 'var(--fg-muted)' }} title="AP invoice — a non-stock supplier bill">AP</span>
                          )}
                        </td>
                        <td style={{ padding: '6px 8px', whiteSpace: 'nowrap', color: 'var(--fg-muted)' }}>{fmtDate(a.invoiceDate)}</td>
                        <td style={{ padding: '6px 8px', color: a.supplierInvoiceRef ? 'var(--fg)' : 'var(--fg-muted)' }}>{a.supplierInvoiceRef || '—'}</td>
                        <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmtRm(a.totalSen)}</td>
                        <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: 'var(--fg-muted)' }}>{fmtRm(a.outstandingSen)}</td>
                        <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                          <MoneyInput bare valueSen={a.amountSen}
                            onCommit={(sen) => {
                              const v = Math.max(0, Math.min(a.outstandingSen, sen ?? 0));
                              setAllocAmounts((prev) => ({ ...prev, [a.piId]: v }));
                            }}
                            inputClassName={styles.fieldInput} selectOnFocus />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </>
                )}
                {/* 预付 — money for this supplier AHEAD of any invoice. Rides
                    the same voucher; the server records it as their advance,
                    knocked off later from the voucher that holds it. */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap', borderTop: '1px solid var(--line)', paddingTop: 'var(--space-3)' }}>
                  <b style={{ fontSize: 'var(--fs-13)' }}>Prepay (advance)</b>
                  <span style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>Paid ahead of a bill, knocked off later from the voucher</span>
                  <span style={{ flex: 1 }} />
                  <label style={{ width: 160 }}>
                    <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Prepay amount</span>
                    <MoneyInput bare valueSen={advanceSen}
                      onCommit={(sen) => setAdvanceSen(Math.max(0, sen ?? 0))}
                      inputClassName={styles.fieldInput} selectOnFocus />
                  </label>
                </div>
                {existingAdvanceSen > 0 && (
                  <div style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>
                    This supplier already holds {fmtRm(existingAdvanceSen)} of unspent advance — knock it off from the voucher(s) that paid it
                    {(advancesQ.data?.advances ?? []).slice(0, 3).map((a) => (
                      <span key={a.pv_id}> · <a href={`/scm/payment-vouchers/${a.pv_id}`} style={{ color: 'var(--c-orange)' }}>{a.pv_number}</a></span>
                    ))}
                  </div>
                )}
                <div style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>
                  Books: Dr {apAccountCode || 'AP'} Account Payable {fmtRm(totalSen)}{advanceSen > 0 ? ` (incl. prepay ${fmtRm(advanceSen)})` : ''} · Cr {creditAccountCode || 'Pay from'} {fmtRm(totalSen)}
                </div>
              </>
            )}
          </div>
        </section>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <section className={styles.card} style={{ maxWidth: 360, width: '100%' }}>
          <div className={styles.cardBody}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-16)', fontWeight: 700 }}>
              <span>Total</span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtRm(totalSen, currency)}</span>
            </div>
            {isForeign && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-13)', color: 'var(--fg-muted)', marginTop: 'var(--space-2)' }}>
                <span>≈ posted to GL</span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtRm(Math.round(totalSen * resolveFxRate(exchangeRate)), 'MYR')}</span>
              </div>
            )}
          </div>
        </section>
      </div>

      {dialog && (
        <ActionResultDialog
          title={dialog.title}
          body={dialog.body}
          primaryLabel={dialog.goTo ? (dialog.goLabel ?? 'Open Voucher') : undefined}
          onPrimary={dialog.goTo ? () => { const g = dialog.goTo!; setDialog(null); navigate(g); } : undefined}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
    </FormTouchScope>
  );
};
