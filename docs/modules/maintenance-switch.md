# Maintenance switch

The IT Hub says whether a system is open. This module makes the ERP close and open by that answer. It is off until someone switches it on in the hub.

## Statuses

| status | who sees what | server |
|---|---|---|
| `open`, `planned` filled (from the notice day the hub sets) | staff signed in: one line with day and time, until they press OK. It comes back the next day, one hour before, and when the time changes | accepts |
| `open`, `cancelled` filled (until the old start) | staff signed in: one line, once | accepts |
| `soon`, from 15 minutes before `startsAt` | everyone: a bar with the minutes left, no OK | accepts, until `serverClosesAt` (90 seconds after `startsAt`) |
| `soon`, past `startsAt` | the cover, once no save is running | accepts, so an order, its payments and its photos all finish |
| `closed` | the cover, on every page, signed in or not | refuses with 503 and `X-System-Upgrade: closed` |

`GET /api/system-upgrade` is the ERP's own status address and always answers 200. `?detail=1` asks the hub afresh and adds `ready`, `missing` (what is not set, in words), and the customer answers waiting (`held`) and needing a person (`failed`); a count that could not be read is null, never 0. Every word on these screens is English and lives in `upgradeWords.ts`.

## Rules that must not break

- A closing planned for later changes nothing until 15 minutes before it: the answer is `open`, and the line is the only sign of it.
- A page that is read uses the last answer of the hub, whatever its age. A save asks the hub first when that answer is older than 90 seconds, and waits 1.5 seconds at most; no reply means the last answer stands. The status address the covered pages ask does the same when its answer is older than 15 seconds, so an old `open` does not uncover a page in the middle. Opening is seen within 30 seconds.
- The line never shows to a customer, on the sign-in page or on the till.
- The gate is the first thing in `fetch`, before the database, sign-in, routes and the duplicate-save record. A new route is closed without doing anything.
- Open while closed: preflight, `/`, `/health`, `/health/db`, `GET /api/auth/status`, the status address, and the two reads `backend/scripts/smoke-check.mjs` makes with `DASHBOARD_API_KEY`. A new release check must be added to `system-upgrade-gate.ts`, or a release during maintenance fails.
- Timers and the scan queue ask the hub before they start and stop from `startsAt`. Queued work is sent to wait again, so it does not use up its tries.
- `POST /api/chat-callback` is the incoming call whose sender is known never to send again. It is kept encrypted in `POD_BUCKET` and put back by `services/heldAnswers.ts`, one at a time, by waiting for the work and reading whether the order carries the answer. Only that removes it. One that did not finish is tried once more in the next round, then goes to the list on Sales Orders. While some still wait, a new answer waits behind them.
- Every other outside sender that may not send again is kept in the same box, encrypted, with the time it arrived (`lib/kept-calls.ts` lists the doors and how each result is read, `services/heldCalls.ts` puts them in). After the opening the ERP calls itself with the kept call and `KEPT_ARRIVED_AT`, so dates, history lines and link expiry follow the arrival, not the opening.
- A call that would be written twice if sent twice is marked before it is put in. Found marked again, it goes to a person. Delivery sheet rows may be repeated; only the rows that did not go in are tried again, and a row whose order somebody changed in the ERP afterwards goes to a person.
- A new outside sender needs a door in `lib/kept-calls.ts`, unless it is proven to send again by itself. Without one it is refused.
- An older answer never replaces a newer one to the same question. A delivery job that staff changed after the customer answered goes to the list, not over their change.
- A refused Clock In or Out leaves one line (time, system, sign-in reference) for the Attendance screen. It is not a clock-in. A line that matches no employee of any company is shown to every company's HR, so it is never lost silently.
- The cover never reloads or unmounts the page. A refused read waits behind it and is asked again on opening; a refused save comes back at once and is not repeated.
- The till (`pos/`) keeps selling. It reads the refusal as offline and shows a strip, never the lost-terminal path.

## Settings

- `SYSTEM_UPGRADE_CODE`: `HC` live, `HC-TEST` staging. Missing means the gate is off, and it says so in the log.
- `SYSTEM_UPGRADE_HOLD_KEYS` (secret): `1:<32 bytes, base64>`; add `2:...` to change keys and keep the old one until nothing waits. Without it everything from outside is refused during maintenance, and lost where the sender does not send again.
- `SYSTEM_UPGRADE_FORCE_OPEN_UNTIL`: a time at most 24 hours ahead. Opens the ERP whatever the hub says.

## Permissions

- Kept answers and Delivery sheet rows (`/api/scm/kept-answers`, on Sales Orders, computer and phone): people who see every order and may edit Sales Orders, for the company they are in. An answer whose order belongs to no company: `*` only. What came from the Google Form, customers' pages and suppliers' pages (`/api/system-upgrade/service-calls`, on Service Cases, computer and phone): `service_cases.write`, for the companies of that person; without a case yet, Houzs. Refused clock-ins: `hr.employees.read` to read, `hr.employees.manage` to clear. The AI connector reaches none of it.

## Gotchas

- A server copy that believes `open` answers at once and asks in the background, so after the closing it can still answer one more read, and a save for up to 90 seconds. Wait for "Safe to start" in the hub.
- The Google Form gets a stand-in case number (9 000 000 000 000 and up) while closed, so its script can send the photos. The real number is kept under `case-numbers/` and a photo that comes later, also after the opening, finds its case by it.
- The sheet also sends the visit dates of service cases (`/api/assr-form-intake/delivery-dates`). They are kept in order. A case that is not found, or that somebody changed in the ERP since, goes to a person.
- The Delivery sheet script never sends a row again after an error, so its rows are answered `ok` and kept. This does not switch the sheet on: it only matters while the sheet sends.
- The pages of customers and suppliers keep showing the cover, with a box to write in (`CustomerBox.tsx`). When the system opens while something in the box is not sent, the cover stays, says we are open again, and goes when the person closes it. A look-up cannot be kept, so `/track`, `/3pl`, the driver's `/d/` page and the calendars only show the cover. Guest meeting rooms (`/api/public/meetings/`) stay open: the IT Hub keeps them.
- One address may send 40 things in 15 minutes from a public page, and public pages stop being kept at 4,000 waiting items. A link that was never given out is dropped when it is put in, with a line in the log.
- Refused, because the sender sends again by itself: `/api/sync/*`, `/api/connect/payments`, `/api/delivery-sheet/em-transporter-updates` and `/po-dates`, and the till. Mail is read again by the mail timer.
- These do not go through the Worker and go on during maintenance: the deploy watchdog and database jobs (`pg_cron`). The nightly cost restamp on GitHub asks the status address first and skips the night when the ERP is closed, closes within 30 minutes, or does not answer.
- Staging has one timer, every 2 minutes, which only puts kept answers back. It sends nothing else.
- The staging pages ask a server at another address, where the browser sends no cookie, so there the tester code travels in `X-Tester-Pass`.
- The 1, 5, 15 and 30 minute timers catch up by themselves. The daily ones (00:05, 10:00 and 10:10) are written down when they come while closed and run once after the opening, one every ten minutes, oldest first (`lib/system-upgrade-timers.ts`). Each only on its own day in Malaysia, and the 10:00 one not after 8 pm, because it writes to people; after that the next day's run has it. A new daily timer must be added there.
- Inside the half-hour timer some jobs look at the hour. Closed for the whole hour, that day's service case digest (10 am) and lorry reminders (8 am) are left out.
