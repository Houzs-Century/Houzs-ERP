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
- An older answer never replaces a newer one to the same question. A delivery job that staff changed after the customer answered goes to the list, not over their change.
- A refused Clock In or Out leaves one line (time, system, sign-in reference) for the Attendance screen. It is not a clock-in. A line that matches no employee of any company is shown to every company's HR, so it is never lost silently.
- The cover never reloads or unmounts the page. A refused read waits behind it and is asked again on opening; a refused save comes back at once and is not repeated.
- The till (`pos/`) keeps selling. It reads the refusal as offline and shows a strip, never the lost-terminal path.

## Settings

- `SYSTEM_UPGRADE_CODE`: `HC` live, `HC-TEST` staging. Missing means the gate is off, and it says so in the log.
- `SYSTEM_UPGRADE_HOLD_KEYS` (secret): `1:<32 bytes, base64>`; add `2:...` to change keys and keep the old one until nothing waits. Without it customer answers are refused during maintenance and lost.
- `SYSTEM_UPGRADE_FORCE_OPEN_UNTIL`: a time at most 24 hours ahead. Opens the ERP whatever the hub says.

## Permissions

- Kept answers (`/api/scm/kept-answers`, on Sales Orders, computer and phone): people who see every order and may edit Sales Orders, for the company they are in. An answer whose order belongs to no company: `*` only. Refused clock-ins: `hr.employees.read` to read, `hr.employees.manage` to clear. The AI connector reaches none of it.

## Gotchas

- A server copy that believes `open` answers at once and asks in the background, so after the closing it can still answer one more read, and a save for up to 90 seconds. Wait for "Safe to start" in the hub.
- A service case sent through the Google Form while closed is refused, because its script needs the new case number to send the photos. The answer stays in the form's own sheet. Whether the script sends it again is not in this repo: compare the sheet after the opening.
- Dates and remarks typed in the HC Delivery sheet are sent by the sheet's own script every 5 minutes, and are refused while closed. Whether the script sends the same rows again is not in this repo: after the opening, look for rows that are still PENDING or show ERR.
- These do not go through the Worker and go on during maintenance: the deploy watchdog and database jobs (`pg_cron`). The nightly cost restamp on GitHub asks the status address first and skips the night when the ERP is closed, closes within 30 minutes, or does not answer.
- Staging has one timer, every 2 minutes, which only puts kept answers back. It sends nothing else.
- The staging pages ask a server at another address, where the browser sends no cookie, so there the tester code travels in `X-Tester-Pass`.
- The 1, 5, 15 and 30 minute timers catch up by themselves. The daily ones (00:05 and 10:10) do not: run them by hand if the window covered them.
