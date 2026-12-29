# Staff reports and chat rules

Required by the app stores for anything staff write to each other, and for AI
answers.

## What staff see

- On every project chat message written by somebody else: **Report message** and
  **Report this person** (computer `components/ProjectChat.tsx`, phone
  `mobile/MobileProjectChat.tsx`). Under an AI assistant answer: **Report this
  answer**. All of them are `components/staffReport.tsx`.
- Reasons: Rude or threatening, Sexual, Not work related or spam, Something
  else, with an optional note. Then: "Thank you. Your report was sent to the
  management."
- Before a person's first chat post: the rules and **I agree**, asked once and
  kept on the server. The computer and phone screens enforce it; the note
  endpoint does not.

## Who sees a report

Holders of `users.manage` for the company (the wildcard role when nobody holds
it) get a bell notice (`content_report:<company>:<id>`, under Updates) and the
list at **Team, Staff reports** (`/team?tab=reports`; on the phone, Profile,
Staff reports). The person reported gets no notice and does not see the report
about themselves. **Remove message** takes a chat message out of the chat (the
row is archived, not deleted; a screen already open drops it on reload).
A message that holds sales numbers
is neither copied into the report nor removed from here: it is voided in the
project, by the people who may do that. **Mark done** only closes the report. To stop a person, disable the account in
Team.

## API (`backend/src/routes/content-reports.ts`, `/api/content-reports`)

| route | who |
| --- | --- |
| `GET /rules`, `POST /rules/agree` | signed in |
| `POST /project-chat` | Projects page; a message of the active company that the caller can read, not their own |
| `POST /assistant` | assistant allowed; the caller's own stored answer |
| `GET /`, `POST /:id/done` | `users.manage` |

The same report twice stores nothing. One open report per reporter about a
person. 20 reports per person per hour. Tables `content_reports` and
`content_rule_agreements`. The AI Connector is never offered these writes. The
store review account is refused (not on its list).

## Where there is nothing to report or block

- **No one-to-one chat exists**, so there is no Block. Add it in the same change
  that adds one-to-one messaging.
- Announcements have no replies and are approved before publishing.
- Task remarks, service case notes and document remarks are work records on a
  document, not chat.
- IT Support replies go to the IT desk, and Mail Center is company email.
