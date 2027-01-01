# Maintenance switch

The IT Hub says whether a system is open. This module makes the ERP close and open by that answer. It is off until someone switches it on in the hub.

## Statuses

| status | who sees what | server |
|---|---|---|
| `open` | nothing | accepts |
| `soon`, from 15 minutes before `startsAt` | a strip with the time | accepts, until `serverClosesAt` (90 seconds after `startsAt`) |
| `soon`, past `startsAt` | the cover, once no save is running | accepts, so an order, its payments and its photos all finish |
| `closed` | the cover, on every page, signed in or not | refuses with 503 and `X-System-Upgrade: closed` |

`GET /api/system-upgrade` is the ERP's own status address and always answers 200. `?detail=1` adds the number of customer answers waiting (`held`) and needing a person (`failed`).

## Rules that must not break

- A closing planned for later changes nothing until 15 minutes before it: the answer is `open`, no strip, and no request waits for the hub.
- The gate is the first thing in `fetch`, before the database, sign-in, routes and the duplicate-save record. A new route is closed without doing anything.
- Open while closed: preflight, `/`, `/health`, `/health/db`, `GET /api/auth/status`, the status address, and the two reads `backend/scripts/smoke-check.mjs` makes with `DASHBOARD_API_KEY`. A new release check must be added to `system-upgrade-gate.ts`, or a release during maintenance fails.
- Timers and the scan queue ask the hub before they start and stop from `startsAt`. Queued work is sent to wait again, so it does not use up its tries.
- `POST /api/chat-callback` is the only incoming call whose sender does not send again. It is kept encrypted in `POD_BUCKET` and put back by `services/heldAnswers.ts`, one at a time, by waiting for the work and reading whether the order carries the answer. Only that removes it; anything else goes to the list on System Health. While some still wait, a new answer waits behind them.
- A refused Clock In or Out leaves one line (time, system, sign-in reference) for the Attendance screen. It is not a clock-in. A line that matches no employee of any company is shown to every company's HR, so it is never lost silently.
- The cover never reloads or unmounts the page. A refused read waits behind it and is asked again on opening; a refused save comes back at once and is not repeated.
- The till (`pos/`) keeps selling. It reads the refusal as offline and shows a strip, never the lost-terminal path.

## Settings

- `SYSTEM_UPGRADE_CODE`: `HC` live, `HC-TEST` staging. Missing means the gate is off, and it says so in the log.
- `SYSTEM_UPGRADE_HOLD_KEYS` (secret): `1:<32 bytes, base64>`; add `2:...` to change keys and keep the old one until nothing waits. Without it customer answers are refused during maintenance and lost.
- `SYSTEM_UPGRADE_FORCE_OPEN_UNTIL`: a time at most 24 hours ahead. Opens the ERP whatever the hub says.

## Permissions

- Kept answers: reading needs the IT pages, settling needs `*`. Refused clock-ins: `hr.employees.read` to read, `hr.employees.manage` to clear. The AI connector reaches none of it.

## Gotchas

- A server copy that believes `open` answers at once and asks in the background, so after the closing it can accept one more request. Wait for "Safe to start" in the hub.
- These do not go through the Worker and go on during maintenance: the nightly cost restamp on GitHub, the deploy watchdog, and database jobs (`pg_cron`).
- The 1, 5, 15 and 30 minute timers catch up by themselves. The daily ones (00:05 and 10:10) do not: run them by hand if the window covered them.
