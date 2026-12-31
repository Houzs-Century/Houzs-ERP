import { PORTAL_URL, STAND_IN_KEY } from "./index";
import { EVERYONE, PEOPLE } from "./hub";
import { STORE_DDL, STORE_TABLE } from "./store";

const HOUZS = "(SELECT id FROM public.companies WHERE code = 'HOUZS')";
const quoted = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;

const at = (days: number, hour: number) =>
  `to_char(date_trunc('day', timezone('UTC', now())) + interval '${days} days ${hour} hours', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

const item = (seed: string, kind: string, company: string, data: object, times: Record<string, string>) => {
  const pairs = Object.entries(times).map(([k, v]) => `'${k}', ${v}`).join(", ");
  const body = `${quoted({ ...data, seed })}${pairs ? ` || jsonb_build_object(${pairs})` : ""}`;
  return `INSERT INTO ${STORE_TABLE} (kind, company, data) SELECT '${kind}', '${company}', ${body}
    WHERE NOT EXISTS (SELECT 1 FROM ${STORE_TABLE} WHERE data->>'seed' = '${seed}')`;
};

const room = (name: string, seats: number, color: string) => ({
  name, location: "Demo office", address: "", floor: "1", seats, equipment: ["TV"], open_days: [1, 2, 3, 4, 5, 6],
  open_from: 9, open_to: 18, color, buffer_min: 0, max_hours: 0, advance_days: 0, active: true, closures: [],
});

const meeting = (title: string, organizer: string) => ({
  title, roomId: null, organizer, bookedBy: organizer, attendees: [EVERYONE, PEOPLE[1]!.key],
  notes: "Invented meeting for the demo copy.", video: { type: "none", url: "" }, reminders: null, guestEmails: [],
  status: "scheduled", startedAt: null, endedAt: null, seriesId: null, createdIn: "HOUZS", linkId: null, guest: null,
});

const ticket = () => ({
  reporter: EVERYONE, title: "Demo: a delivery note prints two pages", description: "Invented request for the demo copy.",
  type: "bug", priority: "medium", status: "resolved", assignee_name: "IT (demo)", unread: true, page_url: null,
  occurred_at: null, events: [],
});

const outbox = (n: number, op: string, docType: string, docNo: string, status: string, rest: string) =>
  `INSERT INTO scm.autocount_outbox (id, company_id, op, doc_type, doc_no, payload, status, attempts, last_error, ac_doc_no, sent_at)
   SELECT '00000000-0000-4000-8000-00000000ac0${n}', ${HOUZS}, '${op}', '${docType}', '${docNo}', ${quoted({ DocNo: docNo })}, '${status}', ${rest}
   ON CONFLICT DO NOTHING`;

const feed = (n: number, docNo: string, status: string, rest: string) =>
  `INSERT INTO scm.venture_portal_outbox (id, doc_no, op, status, attempts, last_error, portal_outcome, sent_at)
   SELECT '00000000-0000-4000-8000-00000000f00${n}', '${docNo}', 'UPDATE', '${status}', ${rest}
   ON CONFLICT DO NOTHING`;

const flag = (key: string) =>
  `INSERT INTO scm.app_config (key, value, description) VALUES ('${key}', 'all', 'Demo copy')
   ON CONFLICT (key) DO UPDATE SET value = 'all'`;

const setting = (k: string, v: string) =>
  `INSERT INTO scm.sync_config (k, v) VALUES ('${k}', '${v}') ON CONFLICT (k) DO UPDATE SET v = excluded.v`;

const MAILBOX = "support@review.invalid";
const CUSTOMER = "customer@example.invalid";

/** The rows the stand-in screens start with, for the copy's build to run once the companies exist. Invented, and
 *  safe to run again. Times are set from the day it runs. */
export const STAND_IN_SEED: ReadonlyArray<{ table: string; sql: string }> = [
  { table: "scm.app_config", sql: flag("scm.autocount_writeback") },
  { table: "scm.app_config", sql: flag("scm.venture_portal_feed") },
  { table: "scm.sync_config", sql: setting("vp.url", `${PORTAL_URL}/api/sync/sales-orders`) },
  { table: "scm.sync_config", sql: setting("vp.secret", STAND_IN_KEY) },
  { table: "scm.autocount_outbox", sql: outbox(1, "create_so", "SO", "DEMO-SO-0001", "sent", "1, NULL, 'DEMO-SO-0001', now()") },
  { table: "scm.autocount_outbox", sql: outbox(2, "create_po", "PO", "DEMO-PO-0001", "pending", "0, NULL, NULL, NULL") },
  { table: "scm.autocount_outbox", sql: outbox(3, "create_so", "SO", "DEMO-SO-0002", "failed", "6, 'Demo: the account book did not take this one.', NULL, NULL") },
  { table: "scm.venture_portal_outbox", sql: feed(1, "DEMO-SO-0001", "sent", "1, NULL, 'applied', now()") },
  { table: "scm.venture_portal_outbox", sql: feed(2, "DEMO-SO-0002", "pending", "0, NULL, NULL, NULL") },
  { table: "scm.venture_portal_outbox", sql: feed(3, "DEMO-SO-0003", "failed", "6, 'Demo: not delivered.', NULL, NULL") },
  {
    table: "public.email_addresses",
    sql: `INSERT INTO public.email_addresses (id, address, label, company_id)
      VALUES ('demo-mailbox', '${MAILBOX}', 'Demo support', ${HOUZS}) ON CONFLICT DO NOTHING`,
  },
  {
    table: "public.email_threads",
    sql: `INSERT INTO public.email_threads (id, mailbox_address, subject, counterparty_email, counterparty_name,
        last_message_at, last_direction, last_snippet, message_count, company_id)
      SELECT 'demo-thread-1', '${MAILBOX}', 'Delivery date for my sofa', '${CUSTOMER}', 'Demo Customer',
        ${at(-1, 3)}, 'inbound', 'Could you confirm the delivery date?', 1, ${HOUZS}
      ON CONFLICT DO NOTHING`,
  },
  {
    table: "public.email_messages",
    sql: `INSERT INTO public.email_messages (id, thread_id, direction, message_id, from_address, from_name,
        to_addresses, subject, text_body, received_at, company_id)
      SELECT 'demo-message-1', 'demo-thread-1', 'inbound', '<demo-message-1@example.invalid>', '${CUSTOMER}',
        'Demo Customer', '${MAILBOX}', 'Delivery date for my sofa', 'Could you confirm the delivery date? Thank you.',
        ${at(-1, 3)}, ${HOUZS}
      ON CONFLICT DO NOTHING`,
  },
  { table: STORE_TABLE, sql: STORE_DDL },
  { table: STORE_TABLE, sql: item("room-1", "room", "", room("Demo Room A", 8, "#3b6e8f"), {}) },
  { table: STORE_TABLE, sql: item("room-2", "room", "", room("Demo Room B", 4, "#8f5a3b"), {}) },
  { table: STORE_TABLE, sql: item("meeting-1", "meeting", "", meeting("Demo: weekly sales review", EVERYONE), { start: at(1, 2), end: at(1, 3) }) },
  { table: STORE_TABLE, sql: item("meeting-2", "meeting", "", meeting("Demo: delivery planning", PEOPLE[0]!.key), { start: at(3, 6), end: at(3, 7) }) },
  ...["HOUZS", "2990"].map((company) => ({
    table: STORE_TABLE,
    sql: item(`ticket-${company}`, "ticket", company, ticket(), { created_at: at(-4, 1), updated_at: at(-1, 1) }),
  })),
];
