# HR Trip Pay

Employees & Attendance > Trip Pay: each driver's commission and the trip
allowances of drivers and helpers, paid on the payslip of the same month.
Code: `backend/src/scm/shared/hr-trip-pay.ts` (all money rules; byte-identical
copy in `frontend/src/vendor/shared/hr-trip-pay.ts`), `backend/src/routes/lib/hr-trip-store.ts`
(loading a month, reading Delivery Planning and Projects), `backend/src/routes/lib/hr-trip-sync.ts`
(the non-destructive read and the nightly run), `backend/src/routes/hr-trip-pay.ts` (routes),
`backend/src/routes/lib/hr-trip-planning.ts` (a row against Planning),
`frontend/src/pages/hr/TripPayTab.tsx`, `tripPlanning.tsx`, `TripRatesDrawer.tsx`.

## Trip month

- Runs from the 23rd of the previous month to the 22nd (`tripMonthBounds`), paid on
  that month's payslip.
- Frozen once the payslip month of the same name is approved or paid
  (`tripMonthLocked`): no row, missed-day or rate change, and the nightly read skips it.
- Money is never stored: it is computed on every read from the rows and the rates in
  force on the month's last day, so a rate change applies without a re-read.

## Rows (`hr_trip_rows`)

- Sources: `PLANNING` (Delivery Planning stops and Projects Setup / Dismantle),
  `SHEET` (pasted Trip Report), `MANUAL` (added by hand).
- Job type = Delivery Planning's own (`DP_ENTRY_MENU`): Delivery order, Setup, Dismantle,
  Supplier, Transfer item, Lorry service, ASSR - Inspection / Pickup / Service, plus
  No allowance. Filled from the stop when read; HR may correct it.
- A row stored before the redesign has `job_type` NULL and is read from its old `kind`
  (`jobTypeOfKind`: FAIR* = Setup, or Dismantle when its Doc No. says so). New rows still
  write `kind` (`kindOfJobType`) so old rates versions can read them.
- Setup / Dismantle carry the project's event type: slug `solo` (or a name with
  "roadshow") = Roadshow, any other event type = Exhibition, none = unknown (pays the
  Exhibition rate).
- State and postcode come from the DO, else the service case (its address, then its
  order), else the manual DP job, else the project. No state = no outstation until HR
  fills it (the page warns).
- `trip_ref` (the DP trip id, or `project:<id>:<phase>:<lorry>`) and `venue_key`
  (`P<project id>`) drive the 2nd-trip rule.
- Who a crew seat is (`seatResolver`): the stored employee id, else the name on the seat;
  a name two people share is nobody. HR changing a name stores the employee it finds.
  Attendance reads the same crew (`tripCrewDays`) for the delivery-day shift, for no auto
  overtime on an outstation day, and for the late clock-out window.
- `hr_edited`: set by any HR edit. A read never overwrites such a row. A Planning row from
  before the redesign whose `updated_at` is later than `created_at` counts as edited.
- Removing a Planning row sets `removed_at` (kept, hidden, paid nothing) so no read adds
  it back. Pasted and manual rows are deleted.
- `source_missing_at`: the row's stop was cancelled or deleted. Flagged on the page; it
  still counts until HR removes it. Cleared if the stop comes back.

## Reading Delivery Planning

- Stops of our own lorry runs in the month (outsourced and cancelled runs, cancelled DOs
  left out); crew from the DO's crew record, else the run's; crew matched to employees
  by user id, else by name (`trip_names`, then the full name, then the same words in
  another order when that fits one employee only, then the short or full name on the
  employee's own Fleet driver / helper row; a name two Fleet rows of different logins
  carry, or a different spelling, stays unmatched).
- Delivery orders (`deliveryOrderRows`): SO deliveries reach Last Mile through the DO
  crew record, not trip stops, so each DO our own lorries ran is a Delivery order row
  (`source_ref` `do:<id>`): date = the day Last Mile shows it on the lorry (`doRunDate`:
  the SO's due date, amended else the customer's, for the SO's newest live DO; an older
  DO of the SO = the Malaysia day of `delivered_at`, else `do_date`), Local Total,
  the DO's state / postcode, crew from `delivery_order_crew` (driver 1 falls back to the
  DO's driver; a seat with no master id keeps the typed name), crew size from that crew.
  Counted: shipped (not DRAFT / CANCELLED), a lorry on the crew. Left out: drop-ship, a
  3PL charge on the DO, an outsourced lorry (`is_internal` false), and a DO a live trip
  stop carries (the stop is its row), and a postage DO, which is not the SO's newest DO either.
- Projects module Setup / Dismantle (`projects.setup_start_at` / `dismantle_start_at`,
  date = first 10 characters, company-scoped): one row per lorry of the phase's crew JSON
  (`setup_crew` / `dismantle_crew`), names matched by name; no crew = the legacy single
  driver. A phase Delivery Planning already carries as a stop (same project, job type,
  date) is not read twice.
- Rules (`planSync`): a new stop is added; a changed stop updates its row unless HR edited
  or removed it; a stop that is gone flags its row.
- "Read Delivery Planning" runs these rules over the whole month now and deletes pasted
  (SHEET) rows. "Paste Trip Report" replaces SHEET and PLANNING rows.

## A row against Planning

- `source_row` = the stop as last read, `source_row_at` = when that last changed. NULL =
  read before this was kept; the next read fills it, with no history line.
- Status (`planningStateOf`): SAME; DIFFERS (HR edited the row and Planning says something
  else); KEPT (HR chose its own version, `source_kept_at`); GONE; UNREAD. The row pays
  what it holds, whatever the status.
- Use Planning (`POST /trip-pay/rows/:id/planning`) copies `source_row` in and lets reads
  update the row again; hand-set allowance and overnight stay. Keep mine sets
  `source_kept_at`, until Planning changes the stop again. HR editing a row that did not
  already differ counts as Keep mine.
- History (`hr_trip_row_changes`, old and new values): APPLIED (the row followed), HELD (HR's
  version stood), GONE, BACK. Kept from 2026-12-25; earlier values were overwritten.
- HR's tick (`checked_at` / `checked_by`, `POST /trip-pay/rows/check`): any change from
  Planning clears it; HR's own edit does not. A row that DIFFERS cannot be ticked. It
  records the check only: payroll does not wait for it.
- Both calls carry the row's `rev`; a row that moved since the page loaded is refused.
- The page: Summary and Trips tabs (`?view=trips`); trips grouped by date and lorry; the
  pills (`?filter=`, `TRIP_FILTERS`) list the rows that need HR. A row whose
  crew is known but none of it is in Employee Master (`notInHr`) is left out of every list
  and count except its own pill, Not in HR (owner 2026-12-25); it pays nobody either way.

## Nightly read

- Cron `5 16 * * *` (00:05 MYT), job `hr-trip-sync` in System Health; every company.
- Months: yesterday's trip month and the one before; locked months skipped; a month with
  pasted rows skipped (HR chose the sheet).
- Days touched (`selectSyncDays`): yesterday; older days whose source changed since the
  company's watermark (`hr_trip_sync_state.watermark`: `updated_at` on trips, dp_orders,
  delivery_orders, delivery_order_crew, projects; `created_at` on trip_stops; a changed
  DO marks each day its run date could be); and days whose stops, or anything they say,
  differ from the stored rows (catches deletions, and sources with no change date such as
  a service case's address). Never today or later. No watermark
  yet = every day up to yesterday.

## Rates (`hr_trip_rate_versions`, effective-dated JSON)

- New shape has `schema: 2`. Saving requires it; the server strips `legacy`.
- A version without `schema: 2` (saved before 2026-11-17) is normalized into the new
  shape for display and keeps its original values in `legacy`; while it is the version in
  force the month is computed by the old rules unchanged (`computeLegacyTripPay`). Never
  rewrite stored versions. No version at all = `DEFAULT_TRIP_RATES` (new rules).
- A version may start on a past date, never inside an approved payroll month.
- Validation (`tripRatesProblem`): commission at most 10%; at most 31 listed cut days; a
  job type + event type once; Setup / Dismantle need an event type; No allowance has no
  rate; a state in one outstation group only; tiers between 22:00 and 04:00, no repeats.

## Pay rules (`computeTripMonth`)

- Commission: drivers only, % of the Local Total of Delivery order rows; crew of 2 and
  crew of 3 (3+ people on the row) rates. Missed working days (Mon-Sat, not a holiday, no
  hours and no leave; or HR's count) cut the rate by the listed percentage points per
  day, added up, then "each later day".
- Allowance per job: drivers only (helpers earn none), the rate of the row's job type
  (Setup / Dismantle also by event type). No rate row = nothing.
- 2nd trip (Setup / Dismantle only), per driver + lorry + day: each distinct (lorry run,
  venue) is a trip; the first pays per trip, each later one the 2nd-trip rate (empty =
  per trip). So a second venue on the same trip, a second run, and Setup then Dismantle
  all pay the 2nd-trip rate. The same run and venue again is the same job, paid once.
- Outstation: once per person per day, the highest-priced group among the states of
  that day's rows (driver or helper price by their role on that row). No allowance rows
  do not count. States in no group = home area.
- Overnight: from the punches. Per night (work date) the highest tier whose clock-out
  time was reached (time measured from noon of the work date, so 01:30 is after 00:00);
  only when the shift lasted over N hours (0 = always); only after a day with a ticked
  job type (none ticked = every night, trip or not). Driver price when they drove that
  day, else helper price.
- Overnight set on a row (`overnight_override_sen`): every person on the row gets that
  amount for that date instead of the punches' (0 = none), once per night, the highest
  when several rows carry one. Not under old rules.
- Month amounts set by HR (`hr_trip_month_amounts`, pencil on the summary): commission, job
  allowances, outstation, overnight of one person; blank = as worked out. A set amount wins
  over rows, rates and row settings until cleared, and is what the payslip pays
  (`applyTripAmounts`). A generated draft payroll needs Regenerate to pick it up.
- Per-row columns on the page (Allowance / Outstation / Overnight) are the crew's
  amounts attributed to the row; old-rules months show none.

## Permissions

- Read: `hr.employees.read` (mounted under `/api/hr`). Change rows, missed days, amounts, rates,
  read Planning: `hr.employees.manage`.
