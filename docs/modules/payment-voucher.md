# Payment Voucher (PV)

Records money leaving the company — expenses, supplier settlements, internal
transfers, and customer refunds. One route serves several document "types"
distinguished by `purpose`. Used by Finance/AP staff; desktop only.

## Statuses and flow

- `DRAFT` → **Prepare** (`/submit`) → still DRAFT, `submitted_at/by` stamped →
  **Check** (`/check`, `checked_at/by`) → **Approve** (`/approve`) → posts the
  GL in the same request → `POSTED` (list pill reads **Approved**).
- Four layers are marker columns on the row, not new status values: `status`
  stays `DRAFT` until approve posts it. No fast path — every voucher walks all
  layers; check and approve can be the same person.
- **Approved but still `DRAFT`** means the approval stamped and the posting died. The detail page shows **Retry posting** (approve key) in place of Approve & post; it calls the same `/approve`, which resumes the post without re-stamping (`approvePaymentVoucherHandler`, pinned in `pvApproval.test.ts`). A chart refusal at posting (account gone, deactivated or a parent header) is 409 `account_invalid` naming the account and the way out.
- **Prepared can still be edited**; **Checked locks editing** (409
  `not_editable` outside DRAFT).
- **The words alone stay editable until Approve** (`PATCH /:id/text`, `pvCanEditText`,
  `scm.payment_voucher.write`; owner 2026-11-06): notes and line descriptions only, the
  body's other fields are ignored, the voucher stays checked, the change is on its trail.
  Approve writes the journal with the lines' words, so approved, posted and cancelled refuse.
- **Description and bank** (owner 2026-11-08): the header `notes` reads **Description** (what the
  money is for); the bank it pays into has its own `pay_to_bank_name/_account_no/_account_name`,
  filled from the supplier or the payment request, editable until Checked (`pvCanEdit`). A voucher
  made before them reads its request's bank, else its supplier's (`payment-vouchers-describe.ts`).
- **Trade finance due date** (`tf_due_date`, owner 2026-12-17): optional on any voucher but a refund,
  never before the voucher date. Typed on the new voucher, or set/changed/cleared on its details at any
  stage but cancelled (`PATCH /:id/tf-due`, `scm.payment_voucher.write`; not money, so approval does not
  lock it), on the trail. Beside it the interest repaid with the principal on that day, typed from the
  bank's notice (`tf_interest_sen`, owner 2026-12-18; empty = not typed; zero or more; only with a date,
  cleared with it; a PATCH that leaves it out keeps it). No fee box: the bank's charge has its own field
  (owner: 手续费现在好像已经有了，重要的是利息罢了). Daily Bank lists the repayment
  and a 10:00 MYT bell reminds the voucher makers (accounting.md, Daily Bank).
- **Payment listing** (`/scm/payment-listing`, `GET /payment-vouchers/listing?from=&to=&stages=`): by
  default Prepared + Checked dated up to today, oldest first, whole (paged); Purpose = the payment
  requests by number and purpose, else the lines; payee and Pay from narrow it on the page.
- **Reject** (either check or approve key) → back to raw `DRAFT`, every mark
  cleared, reason on the audit trail.
- **Withdraw** — preparer's own back-out — only works before Check.
- `CANCELLED` reverses the GL and unwinds settlement; retains any adopted FX
  rate (does not revert to 1).
- Batch actions (Prepare/Check/Approve&post) run in **voucher-date order**,
  never tick order — the formal number mints at Check.

## Permissions

- `scm.payment_voucher.create` — create, OCR extract.
- `scm.payment_voucher.write` — edit DRAFT, withdraw, attach/delete files.
- `scm.payment_voucher.check` — Check step.
- `scm.payment_voucher.approve` — Approve step (also allowed to reach `/post`).
- `scm.payment_voucher.post` — direct post (normally reached through approve).
- `scm.payment_voucher.cancel` — cancel a POSTED voucher.
- All gated behind area guard `scm.finance.accounting`.

## Rules that must not break

- A `purchase_invoice` on hold cannot be settled — `allocationPisOnHold`
  refuses 409 `allocation_on_hold` at the point the invoice id enters; fails
  closed on a read error.
- **`applied_sen`, not `amount_sen`, is what a cancel reverses** — record what
  the DB actually applied (post-clamp), never the requested amount.
- Never cap an allocation in the caller — the clamp is evaluated by Postgres
  (`scm.settle_pi_paid_sen`) at write time under a row lock; a caller-side cap
  lets two vouchers each pay their "share" and double-pay the invoice.
- FX rate adoption (`planPvRateAdoption`) only ADOPTS when the PI's stored
  rate is exactly 1 (never-set marker); any other stored rate is left
  UNCHANGED (`report_mismatch`) — never overwrite a real rate. An adopted rate
  also re-posts the PI's ledger entry at it, on the PI's own date
  (`ledgerFollowsPi`); a refusal comes back in `ledgerErrors`, the payment stands.
- The rate/recost step must never throw — the money already left the bank;
  every failure is logged and stepped over.
- A negative or fractional amount is refused (400), never silently clamped to
  0.
- **Bank Charges** (`bank_charge_sen`, header, MYR sen) is not in `total_sen`.
  On post it adds Dr `900-B001` / Cr the PV's bank to the same journal, in MYR
  as keyed (never through the exchange rate); a cancel's contra reverses it.
  900-B001 not an active expense leaf of the company = post refused 409
  `bank_charge_account`. Negative/fractional refused 400 `bank_charge_invalid`.
- An allocation names a PI **or** an AP invoice, never both or neither
  (`allocation_two_targets` / `allocation_pi_required`).
- An invoice a saved unposted (Draft/Prepared/Checked) voucher already applies
  to must be excluded/reduced in the picker (`pendingReservations`) — else two
  vouchers can apply the same invoice in full.
- Paid From must be a money account (`acc_money`); server refuses any non-money
  credit account. It pre-fills the company's `BANK_PAY_DEFAULT` (Settlement
  Setup "Pay from"), which is `BANK_DEFAULT` (where transfers are received) until set.
- Lines take only LEAF, non-control accounts (`requireLeafAccount`) — except
  the AP control debit (AP Payment) or AR debit (Customer Refund), which are
  the one exempted line each.
- AP Payment debits the **supplier's own control** account (400-0000 normal,
  405-0000 for an "other creditor"/405-prefixed supplier) — refused
  `wrong_ap_control` otherwise.
- `voucher_date`: create defaults to today when blank; **edit refuses a blank
  date** (400 `voucher_date_required`) — the column is NOT NULL, do not
  "harmonise" the two paths.
- `POST /:id/post` and the cancel path must stay company-scoped (was
  unscoped once — a cross-company id could post/cancel another company's GL).
- The idempotency read before posting must report its own failure (500), never
  treat a failed read as "no existing JE" — that caused a double-post.
- Attachments: a CANCELLED voucher accepts no more files (409
  `voucher_cancelled`); delete is refused once `checked_at` is stamped (409
  `evidence_locked`).
- Foreign-currency guards (`fx-guard.ts`) block a new/flipped non-MYR
  GRN/PI/PV with no positive rate anywhere (422 `foreign_rate_unset`) — not a
  PV route itself, but the PV's error message points at it.
- `CurrencySelect` and its FX logic (`fx-rate.ts`) are shared with GRN and PI
  — a change there touches three documents.
- There is **no mobile surface** for this module.

## Gotchas

- Two logical documents ride one route/table: **Payment Voucher**
  (`purpose='OTHER'`, free-text payee, hand-written lines, no supplier) vs
  **AP Payment** (`purpose='SUPPLIER_PAYMENT'`, supplier required, tick
  invoices to pay, page composes the single AP-control GL line) — do not
  reintroduce a "Purpose" dropdown; the document type IS the purpose.
  **Customer Refund** (`purpose='CUSTOMER_REFUND'`) is a third kind: no
  payee/lines, names an SO/SI, composes a single Dr AR line, refundable only
  up to booked-minus-already-refunded headroom; an SI can only be refunded
  once CANCELLED.
- A bill on New AP payment opens in its own tab; what was typed is kept under the
  address's `keep` (`ap-payment-draft.ts`) and its Back returns to it as it was.
- An **AP Payment prepay** beyond ticked invoices books to
  `scm.acc_supplier_advances`; spending it (`/apply-advance`) posts nothing
  new, only settles `paid_sen`/`applied_sen` — a voucher whose advance has
  been spent refuses to cancel (`advance_applied`).
- The OCR bill reader (`/payment-vouchers/extract`) **writes nothing** — every
  scan lands on the New page for a human to confirm before save; supplier
  matching falls back to NO match rather than guess wrong.
- The bill pile (`PaymentVoucherScan.tsx`, PV and AP alike) sends **one bill
  per request, three at a time** (`READ_AT_ONCE`), at most 50 files a pile
  (`MAX_PILE_FILES`): one request for the whole pile read the bills one after
  another and outran the browser's wait (owner 2026-10-05). A bill that fails
  is read again alone. The bill readers (`/payment-vouchers/extract`,
  `/credit-notes/scan`, `/payment-requests/read-bill` — `BILL_READER_PATH` in
  `authed-fetch.ts`) get the 120 s scan wait, and their timeout says nothing
  was saved instead of the duplicate-save warning.
- The screens read bills through the scan queue (`scm/lib/ai-read-jobs.ts`,
  client `ai-read-job.ts`): `POST <reader>/enqueue` answers at once with one
  job per bill (a `scm.scan_jobs` row, `document_type` `AI_*`), the queue
  consumer runs the unchanged handler, the page polls `GET <reader>/jobs?ids=`
  and shows each bill queued / reading / read / failed. Same file from the same
  company while its read is running reuses the job (`file_hash`); a read idle
  5 minutes is failed by the poll. The receipt read (`/scan-payment/extract`)
  goes the same way. The synchronous doors stay for old open tabs.
- Every way out of the pile carries the bill's own pages through `pv-file-handoff.ts` (module stash, never `location.state`): Open as voucher, Open as AP invoice, and Open as bill / Open as ONE bill (New Purchase Invoice, which uploads them to `POST /purchase-invoices/:id/files` right after the create; a failed page is named in the result dialog, never un-saves the invoice).
- The pile sorts what it read (`bill-pile-sort.ts`): a payment slip, a listing
  without amounts and a page repeating a receipt (same number and total) are set
  aside: evidence, never a line. A **claim form** whose rows carry amounts that
  add up to its total IS the claim: its rows are the voucher's lines, and the
  receipts it lists (by amount) and the other pages of its own file are set
  aside as its evidence and open with it. "It is a bill" overrules any of it.
- The pile lives in `bill-pile-store.ts` (one per company and per kind) while
  the tab lives (owner 2026-10-06): opening a bill and coming back finds the
  rest as read, each opened bill says so, and `BackToPile` on the AP Invoices,
  Payment Vouchers and New voucher pages offers "Back to Scan bills (N left)".
  A read stamped with an ended run (Clear the pile, a re-read) is dropped.
- A bill whose printed number **and** date sit on another live request,
  voucher or AP invoice (`lib/bill-matches.ts`, `GET
  /payment-requests/bill-matches`) is said on the voucher form, beside each
  read bill in the pile, and on the AP invoice form — a warning, never a block;
  an AP invoice being edited is never its own match (`excludeApInvoice`).
- One voucher may answer several waiting payment requests (Payment requests To do: tick, **Make ONE voucher**; `?fromRequests=`, body `paymentRequestIds`): one line per request, each line's account from the payee's past bills (as one request's lines get), the payee only when all name the same one, the bank only when all that name one name the same account (bank + account number however written; a holder named two ways takes the name that is a request's payee, else Finance types it); every request is claimed for the voucher or none is (`linkPaymentRequests`). Refund requests and balances on an AP invoice cannot be ticked.
- A payment request raised from a PMS row (owner 2026-10-08) keeps the row
  (`acc_payment_requests.checklist_item_id`,
  `backend/src/scm/lib/pms-checklist-source.ts`): only an event's CONTRACT row,
  not N/A, of the request's own event (none named = the row's); the event
  stays when the request is edited (`checklist_event_locked`), and 申请付余额
  keeps the row. The row reads its requests back through
  `GET /payment-requests/from-checklist?items=` — a requester's own, Finance's all.
- Requests waiting for Finance (owner 2026-10-08) are counted, never listed, by
  `GET /payment-requests/waiting-count` — the page's 「Waiting for Finance」: SUBMITTED,
  plus an answered one whose AP invoice (or, without one, voucher) is cancelled
  or gone; 0 for anyone but Finance. It feeds the Payment Vouchers page's reminder
  (`PaymentRequestsWaiting.tsx` → `/scm/payment-requests?filter=waiting`) and the
  red count on Money out › Payment Requests; Finance sees that entry only — the
  Workspace one is the requester's (`hidePerm`).
- A Sales Order's Refund button raises a payment request, not a voucher (owner
  2026-10-14; `backend/src/scm/lib/refund-request.ts`): the customer as payee,
  the reason and the customer's bank required, a file not;
  `refund_source_type`/`refund_source_doc_no` name the order. While it waits
  (submitted, or its voucher cancelled) it holds that much of the order's money
  — in `ordersMoney` and in the refund headroom (`loadRefundSource`) alike.
  Only a Customer Refund voucher on that order answers it
  (`refundAnswerRefusal`: `refund_request_needs_refund`, and
  `request_not_a_refund` the other way round), and its own amount is left out
  of the headroom (`excludeRequestId`; PV New `?type=refund&fromRequest=`);
  Finance's Return is the rejection. Before Finance may answer it, it is
  approved once (owner 2026-11-27) by a holder of `scm.so_cancel.approve_l2`
  (`REFUND_APPROVE_KEY`), never its requester (`self_approval`), on the
  Cancellation Requests inbox, the SO Amendment queue (desktop and phone, its
  badge counts them) and Finance's To do (rule `refund-approve`, on the desk of
  whoever holds the key by role, not among the requests to make into vouchers)
  — `refund_not_approved` until then; that approver may reject it while it waits.
  An order cancelled on its cancellation's level-2 signature approves its refund
  requests with that signature (owner 2026-12-01): the waiting ones when the
  cancel runs, a later one as it is raised (`approveRefundsWithCancel`,
  `cancelSignatureOf`) — never one that signer raised. The voucher pays no more than the requests asked
  (`refund_over_request`, create and edit), and a Sales Order's Customer
  Refund voucher always answers a request (`refund_needs_request`). It is never edited
  (`refund_request_fixed`) and takes no balance (`refund_no_balance`). Its
  requester reads it on Payment Requests without the key — every caller reads
  their own requests there, a Sales caller reaches the router
  (`requireScmAccess`), and the list says `mayRaise` so the page offers New
  request only to the key and Finance.
- Finance's 欠正式单 remark (what to follow up) rides the mark: written with the
  tick on PV New / the AP invoice form (`officialDocNote`) or on the detail
  (`POST /official-docs/:kind/:id` with `note`), at most 500 characters; a
  blank re-mark keeps the remark that is there.
- Vendor memory (`scm.acc_vendor_memory`) only learns from what the operator
  actually **saved**, never from a model guess; AP payments teach nothing
  (their one line is fixed by role). It is a read line's last fallback: the
  vendor's own saved lines come first (accounting.md, OCR pre-fill). A save
  from a bill read (`printedName`) also writes the row keyed by the printed
  name; from an AP invoice that row keeps the supplier picked (`supplier_id`),
  and a voucher keeps the supplier already there.
- Numbering: a new voucher mints on a per-company **Draft series**
  (`{co}Draft-YYMM-NNN`); the **formal** number
  (`{co}{bankLetter}PV-YYMM-NNN`, or fixed `{co}CPV-...` for cash) mints only
  at Check — a bank with no configured letter refuses the check (409
  `bank_letter_missing`).
- Internal transfers and cash bank-ins ride this same document (non-AP mode,
  a 付款/内部转账 toggle) — the route refuses a line debiting the Paid From
  account itself (`same_account`).
- Print/attachments: the bill(s) the OCR read should be attached to the
  created voucher (`pv-file-handoff.ts` stash, module memory — never
  `location.state`) so `print-bundle` can append them after the voucher page,
  then the files of every AP invoice and purchase invoice it pays;
  a print must refuse rather than silently omit files it cannot list.

## Where the code is

- `backend/src/scm/routes/payment-vouchers.ts` — routes, handlers; `payment-vouchers-describe.ts`
  (purpose + bank), `payment-vouchers-listing.ts` (the Payment listing).
- `backend/src/scm/routes/pv-files.ts`, `backend/src/scm/lib/doc-files.ts` —
  attachments + print-bundle.
- `backend/src/scm/lib/pv-approval.ts` — the four-layer state machine.
- `backend/src/scm/lib/pv-rate-adoption.ts` — the FX-rate decision table
  (pure).
- `backend/src/scm/lib/pi-settlement.ts`, `backend/src/scm/lib/recost.ts`,
  `backend/src/scm/lib/fx.ts`, `backend/src/scm/lib/fx-guard.ts`,
  `backend/src/scm/lib/doc-no.ts`, `backend/src/scm/lib/pv-refund.ts` —
  settlement, costing cascade, FX helpers, numbering, refund rules.
- `backend/src/acc/bill-extract.ts` — OCR extraction; `acc/line-account-memory.ts` — a read line's account.
- `frontend/src/pages/scm-v2/PaymentRequests.tsx` (申请付款; `?open=<id>` opens
  one) over `PaymentRequestForm.tsx` (the request form — also opened from a
  PMS CONTRACT row with the row's files as the bill).
- `frontend/src/pages/scm-v2/PaymentVouchers.tsx` (list), `PaymentListing.tsx` (the day's payments,
  `payment-listing-pdf.ts` over `listing-pdf.ts`), `pv-pay-to.ts` + `PvPayToFields.tsx` (the bank fields),
  `PaymentVoucherNew.tsx` (create/AP Payment/refund/transfer),
  `PaymentVoucherScan.tsx` (bill pile), `PaymentVoucherDetail.tsx`
  (detail/edit).
- `frontend/src/vendor/scm/lib/payment-voucher-queries.ts`,
  `payment-voucher-pdf.ts`, `pv-file-handoff.ts`, `pv-type-label.ts`.
- `frontend/src/pages/scm-v2/fx-rate.ts` — shared FX resolution (GRN/PI/PV).
