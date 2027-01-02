# Delivery to invoice

Owner 2026-12-08: the driver's Delivered (with photos) is the sale, and the order gets one sales invoice when its last priced line is delivered. A driver's Problem holds that invoice until Operation decides. A delivery return of invoiced goods credits the invoice by itself.
The whole flow is behind a per-company switch with a start day, off until the owner picks the day. Off = the old behaviour, unchanged.

## The switch

- `scm.acc_company_settings.delivery_invoice_flow_enabled` + `delivery_invoice_flow_from` (DATE). On needs a start day; a switch with no day is off (`flowActiveOn`).
- Set on Finance → Setup → Delivery to Invoice (`/scm/delivery-to-invoice`; the menu entry and the page open for Finance by `scm.payment_voucher.post`; the page also opens for whoever can open Delivery Problems (delivery page access or the `scm.do.problems` capability), from its Problem reasons button; Operation has no menu entry), card "Delivery to invoice": `PUT /delivery-problems/flow`, Finance only (`scm.payment_voucher.post`), active company only. A start day in the past is refused; a start day already reached cannot be moved, only switched off.
- Nothing delivered before the start day is invoiced by the flow, and from the start day the old final-invoice trigger (`auto-final-invoice.ts`) hands over to the flow (`delivery_flow_waiting`): older uninvoiced orders stay with Finance (owner: 以前还没开 sales invoice 的，先不理).
- Deposit invoices are not changed: the invoice the flow raises closes them like any final invoice.

## Driver and office buttons (flow on for the DO's company today)

- The phone (Mobile POD, job stop) and the desktop `DoPodUpload` (side panel of Delivery Planning and Last Mile Delivery, lists of Delivery Problems) both offer Delivered and Problem.
- Delivered needs at least 1 photo; it delivers the DO as before and runs the order's invoice.
- "Delivered on": the office gives the day with Delivered (`deliveredOn` on `PATCH /delivery-orders-mfg/:id/status`, flow on or off), from the DO date to today. It is saved as `customer_delivered_date` in the same write, before the invoice, which is dated by it; `delivered_at` stays the moment of the press. The box opens on today, and blank once the delivery's due day (`dueDayOf`) has passed: a late press never becomes today's sale unseen. A day before the start day is taken, with a warning that no invoice follows.
- The driver is not asked and may not send a day (403 `office_only`): the press at the door is the day. A press with no day (right-click Mark Delivered, the scan page, the AI connector) keeps the day the DO has, else takes today.
- Problem needs no photo (the desktop form has none); the reasons are the company's list, a reason marked "needs a note" needs a note. The DO is not delivered; the report holds the order's invoice (`delivery_issues.holds_invoice`) and the `scm.do.problems` holders are told.
- While a Problem waits for Operation, the phone and the DO page say so and offer neither button again.
- A report on a delivery that has already arrived is the old "Delivered with issue": it holds nothing; with the flow on its kinds come from the same list.
- `POST /delivery-orders-mfg/:id/delivery-issue` decides held or not (`!doHasArrived(status)`); `GET /delivery-orders-mfg/:id/problem-flow` gives the switch and list for the DO's company (the crew read it on the POD context as `problemFlow`).

## Problem reasons

- `scm.delivery_problem_reasons`, one list per company; no rows = the built-in list (`backend/src/scm/lib/delivery-problem-reasons.ts`, frontend mirror `DEFAULT_PROBLEM_REASONS`); a company with a saved list does not get new built-in reasons. The same list is used for a "Not delivered" stop when the flow is off (`delivery-tms.md`).
- Edited on the same page by `scm.config.write` holders (Operation and Purchasing): rename, reorder, add, switch off, needs-a-note. A saved reason is never deleted, only switched off, so old reports keep their words; at least one stays on; no word twice; at most 80 characters.
- Reports show the company's current words (`withReasonLabels`).

## Delivery Problems (`/scm/driver-problems`, phone: Logistics → Delivery Problems)

- Read: Delivery Order view (`scm.sales.delivery`) or the position capability `scm.do.problems` ("Delivery problems", seeded to Senior Operation Executive, Operation Executive, Logistic Admin and the Operation Manager seat; a tick in Roles & Permissions). Deciding needs the capability.
- To decide: held Problems not settled (case open or not) and after-delivery reports with no case. Decided: the rest (`?view=done`). Also listed: deliveries marked delivered without a photo since the start day, which the invoice does not count until a photo is added (desktop "Add photos") or Operation counts them.
- Also listed: deliveries whose day passed with nobody pressing Delivered (`unpressed`, flow on), by transporter with the amount. They still show under "Delivered" on Delivery Planning, so no other screen says their invoice is missing. Left and not arrived, due (`dueDayOf`) from the start day to yesterday; not East Malaysia or Singapore, not with an open Problem, not with nothing left to invoice. One moved to a later date leaves the list until that day passes. Salespeople see their own; "Delivered or Problem" is for whoever may edit delivery orders.
- Both tabs, desktop and phone, group the reports by what happened (Not delivered: held or not delivered; Reported after delivery; Waiting for service case), then by problem in the Problem reasons order, with counts; a report with several problems sits once, under the first in that order (`groupDeliveryProblems`).
- One decision per report; a second answers 409 `already_settled`. `resolution` is `counted`, `rescheduled` or `case_closed`, always with `resolved_at` (CHECK).
- Count as delivered: the DO is marked DELIVERED through the one status writer (stock, SO sync, its refusals) and dated the day the driver reported (MYT); a DO the office already marked delivered keeps its status and its own day. Then the order's invoice runs. A cancelled DO is refused (use Reschedule). On an after-delivery report it only marks it handled.
- Open service case: opens the New Service Case form filled from the report and writes nothing; only Create Case opens the case (`docs/modules/service-case.md`). The Problem stays held. Completing the case (`services/assr.ts` stage → completed) counts it delivered the same way, and the invoice is dated the completion day. Operation may still Count as delivered before that.
- Undo delivered on a DO whose Problem was counted or case-closed clears that decision (`reopenCountedProblems`): the report waits for Operation again, so the next delivery neither counts without a photo nor takes the old case's date. A Problem whose case is already closed shows as to decide.
- Reschedule: the DO is cancelled first through its own route (reason, stock back), then the report is marked rescheduled. No invoice; open a new DO from the order. Refused on an after-delivery report and on a DO not cancelled yet.

## The invoice rule (`scm/lib/delivery-invoice-flow.ts`, run by `delivery-invoice-run.ts`)

- A delivery counts when it has arrived (`doHasArrived`), holds no open Problem, and has at least 1 POD photo or was settled by Operation (counted or case closed).
- The order is invoiced when every live priced line (not cancelled, qty above 0, total above RM 0), and every free mattress, bed frame or sofa, is covered by counting deliveries, net of returns (`linesToWaitFor`). A free pillow or protector never holds it: still owed, it is on the invoice at RM 0 as `To follow` (`giftsToFollow`; `accounting.md`). An order free throughout needs every line.
- One invoice per order, built from the counting deliveries not on an invoice yet (`si-from-do.ts`), dated the latest day among those that charge something (`invoiceDayOf`: a free gift sent later does not move it), raised only when that day is on or after the start day. A delivery already on an invoice is never billed again (a gift sent later raises no RM 0 invoice).
- Runs after every event that can complete an order: Delivered, photos added later, Count as delivered, a case completed, the order turning DELIVERED, and the daily catch-up (10:10 MYT, `sweepDeliveryInvoices`, deliveries since the start day). Best-effort: a delivery never fails because of its invoice; a failure is logged and the next event or the catch-up retries.
- An invoice a person cancelled is not raised again by itself (`leftToFinance`, status `invoice_cancelled`): when a delivery to bill was on a cancelled invoice and the cancel came after the goods arrived (or after Operation settled its Problem), the order waits for Finance, who reopens the invoice or uses Transfer to Sales Invoice. It is raised again only when that delivery was undone and delivered again, or a new delivery brings a priced line (one invoice for both). The cancel time is the invoice's CANCEL row in `entity_audit_log`, its `updated_at` when that row is missing. Finance → Not yet billed tags such deliveries "Invoice cancelled" (`?age=cancelled`).

## Returns raise their credit note (`scm/lib/return-auto-credit.ts`)

- Not at save (owner: 「等3天再开」): the daily run (10:10 MYT, `sweepReturnCredits`, after the invoice catch-up) takes each live return saved 3 or more days ago (`RETURN_CREDIT_WAIT_DAYS`, by its saved day in MYT, 60 days back at most) in a company with the flow on. Within those 3 days the return is corrected or cancelled freely: there is no note yet.
- For a return dated on or after the start day, the goods it brings back that an issued invoice billed get a credit note at what that invoice charged (`cn-from-return.ts` pricing), dated the return day, posted and knocked off that invoice. What the invoice no longer owes stays with the customer for the order's next invoice.
- Only units no live note credits yet: Finance may raise the note by hand earlier, and the run then has nothing left; a second run never stacks. Before the start day, or past the 60-day look-back, Finance raises it by hand as before ("Awaiting credit note" on the return).
- The note then holds the return (`dr_credit_noted`): to cancel the return or cut a credited line, cancel the credit note first.
- Once a credit note raised from a return is cancelled (by the run or by hand), the run leaves that return to Finance (status `note_cancelled`); the return and the cancel question say so.

## Gotchas

- Hono routes are strict: the list is `GET /delivery-problems?state=`, not `/delivery-problems/?state=`.
- The phone app reads the URL only at start, so Delivery Problems has its own phone screen (`MobileDriverProblems.tsx`) sharing `use-problem-decisions.ts` with the desktop page.
- The list carries customer names: keep its read behind Delivery Order view or the capability, never `openRead`.

## Where the code is

- Backend: `scm/lib/delivery-invoice-flow.ts`, `delivery-invoice-run.ts`, `delivery-invoice-settings.ts`, `delivery-problems.ts`, `delivery-problem-actions.ts`, `delivery-problem-reasons.ts`, `delivery-issue.ts`, `delivered-on.ts`, `unpressed-deliveries.ts`, `return-auto-credit.ts`; routes `scm/routes/delivery-problems.ts`, `delivery-issues.ts`, `routes/assrDeliveryIssue.ts`; migration `20261208T2200_scm_delivery_invoice_flow.sql`.
- Frontend: `pages/scm-v2/DriverProblems.tsx`, `DeliveryProblemSettings.tsx`, `use-problem-decisions.ts`; `components/scm-v2/DoPodUpload.tsx`, `components/DeliveredOnField.tsx`, `components/assr/ReportCaseForm.tsx`; `mobile/MobilePOD.tsx`, `MobileJobStop.tsx`, `MobileDriverProblems.tsx`, `DeliveryIssueForm.tsx`, `MobileReportCaseForm.tsx`; `vendor/scm/lib/delivery-problem-queries.ts`, `delivery-issue-queries.ts`, `use-delivered-on.ts`.
