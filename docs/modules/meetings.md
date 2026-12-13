# Meetings

Meeting rooms shared by every company and every ERP (Houzs, Hookka, Theconts, Carres).
The data lives in the Houzs IT Hub (`houzs-hub` `routes/sysMeetings.ts`); this ERP only
relays (`backend/src/routes/meetings.ts`) and draws (`frontend/src/pages/Meetings/`, a copy of the
hub's own page; `kit.tsx` is the only file that maps it onto Houzs's client, tabs, date field and branding).

## Who can do what
- Every signed-in staff user: see the calendar, book, invite anyone in the staff list of
  any company, make guest links.
- `meetings.manage_rooms`: add and change rooms (seats, location, hours, rules, closed
  dates) and see the Change log. Checked in the router and sent as `X-Can-Manage-Rooms`.
- Only the organiser, or whoever booked on their behalf, can move, change, start, end or
  cancel a meeting (the hub refuses others with 403).
- Guests (no login) at `/book/:code` pick the room, the day and the time range; they see when each room is taken, never what or by whom; confirmed at once. Making a link presets nothing about the booking: every room, within its own opening hours and longest booking (Rooms). The link only has a name (optional), an end date or none, anyone or staff only, and who is told (optional).

## Booking rules (all enforced by the hub)
- A person already in a meeting at that time cannot be booked: 409 with who and when, plus
  the next time everyone is free. The system never drops a person; the organiser removes them.
- A room already booked, or inside its gap between meetings, cannot be booked: 409 with
  other free rooms that fit everyone and the next free time.
- Room rules: closed dates, longest booking, how far ahead. Outside a room's usual hours is
  allowed (overtime) and counted as after hours, not in the occupancy percentage.
- Occupancy = hours booked inside usual hours / usual hours that week.
- Online needs a join link (Google Meet makes one on save when the hub has the key).
- A meeting starts and ends by the clock; Start and End are optional. End early frees the room.
- Running over: nothing happens; the organiser edits the end time.
- Repeats: daily, weekdays, weekly, every 4 weeks, until a date (at most 120). Clashing
  occurrences are skipped and counted. Changing or cancelling asks "this" or "this and following".

## Identity and directory
- A person is their email in lower case, else `<hub system>:<user id>`, so one person in two
  ERPs is one calendar. The hub key follows the active company (`IT_HUB_API_KEY_<code>`).
- `services/meetingsDirectory.ts` sends every active user with company name and Org Chart
  department once an hour (cron, job `meetings-directory`). A user with no company grant is
  sent with every company.

## Gotchas
- The 409 body is relayed unchanged; the page builds the conflict dialog from it
  (`lib/meetings.ts` `readConflict`). A hub 401 becomes 502, never 401.
- Files: `GET /meetings/:id/files/:fid` serves only png / jpeg / gif / webp / pdf as their type (`PREVIEW_TYPES`); anything else is `application/octet-stream` + `attachment`, because the hub keeps the uploader's type. The page passes no type hint.
- Guest links come 1 page at a time: `GET /links?cursor=<id>` forwards only a numeric cursor and the hub's
  `nextCursor` comes back for Load more.
- The Email tab names the signed-in company's ERP (`Houzs ERP`, else `<company short name> ERP`).
- Not connected (no `IT_HUB_URL` or key) = 501, and the menu row is hidden with IT Support's.
- Emails: the hub writes them; `services/meetingMail.ts` collects this company's with its hub key, sends them
  through `sendEmail` (purpose `meeting`, no outbox retry: the hub retries) and reports each result. Runs after
  a booking, change or cancel here and from the 5-minute cron (reminders). WhatsApp is not connected yet.
