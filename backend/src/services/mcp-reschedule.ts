import { chatCard } from "./mcp-chat-card";
import { HC_MESSAGE_STATUS_VALUES } from "../scm/lib/message-status-values";
import { PENDING_TTL_MS } from "./mcp-actions";
import { bulkPayload, bulkRowsOf, prepareRows, type ProposeOne } from "./mcp-bulk";
import { BULK_MAX } from "./mcp-bulk-store";
import { doHasArrived } from "../scm/shared/do-shipped-states";
import type { RouteOut, RouteWriteDeps } from "./mcp-route-writes";
import { dateWriteBefore, sittingOrders, sittingPart, type SittingOrder } from "./mcp-sitting";

type Obj = Record<string, unknown>;
const isPlain = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export const RESCHEDULE_TOOL = "propose_reschedule";
/** Two writes an order, inside the most writes one approval may hold. */
export const RESCHEDULE_MAX = BULK_MAX / 2;
const READ_AT_ONCE = 5;

/** What the card says before Approve, each line something the two board routes really do (owner 2026-12-25). */
export const SITTING_LINES: readonly string[] = [
  "For each order the delivery date is changed first, then the message status. If the date does not go through, that order's status is left as it was. The other orders still run.",
  "Changing the date does what the Delivery Planning board does: an order already on a lorry run is moved to that lorry's run on the new day, and one is made if there is none.",
  "An order with several delivery orders: those that follow the order's date move with it; those with a date of their own, or already arrived, keep theirs.",
  "Changing the message status only changes the status. No WhatsApp message is sent.",
  "A date is put back by changing it again; it is not on the Undo list.",
];

const refuse = (text: string, status: number, note: string): RouteOut => ({ text, isError: true, status, note, target: RESCHEDULE_TOOL });

function realDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === v;
}

type Asked = { number: string; date: string; status: string; again: boolean };

function askedOf(one: unknown, i: number, all: { date: string; status: string }): Asked | string {
  if (!isPlain(one) || !str(one.number)) return `Order ${i + 1}: give its number, e.g. HC-SO-012916.`;
  const number = str(one.number);
  const date = str(one.date) || all.date;
  const status = str(one.message_status) || all.status;
  if (!date && !status) return `${number}: give a date, a message_status, or both.`;
  if (date && !realDate(date)) return `${number}: "${date}" is not a real date. Use YYYY-MM-DD.`;
  if (status && !(HC_MESSAGE_STATUS_VALUES as readonly string[]).includes(status)) return `${number}: "${status}" is not a message status the board has.`;
  return { number, date, status, again: one.again === true };
}

const listedTwice = (list: readonly Asked[]): string[] => [...new Set(list.map((x) => x.number).filter((n, i, a) => a.indexOf(n) !== i))].map((n) => `${n}: it is in the list twice.`);

type Read = { asked: Asked; order: Obj } | { why: string };

async function readOrder(deps: RouteWriteDeps, asked: Asked, company: string | null): Promise<Read> {
  const readBy = (number: string) => deps.read(`/api/record-reads/planning-job/so/${encodeURIComponent(number)}`, company);
  const tidy = asked.number.replace(/\s+/g, "").toUpperCase();
  const typed = await readBy(asked.number);
  const r = !typed.ok && typed.status === 404 && tidy !== asked.number ? await readBy(tidy) : typed;
  if (!r.ok) return { why: `${asked.number}: ${r.status === 404 ? "no sales order found by this number among those you may open" : r.status === 401 || r.status === 403 ? "you may not open it" : r.message}.` };
  const order = isPlain(r.value) ? r.value : {};
  if (str(order.status).toUpperCase() === "CANCELLED") return { why: `${asked.number}: this order is cancelled.` };
  if (asked.date && (doHasArrived(str(order.status)) || str(order.status).toUpperCase() === "CLOSED")) return { why: `${asked.number}: this order is already ${str(order.status).toLowerCase()}, so its date is not moved from here. Its message status alone can be changed; to move the date, use the Delivery Planning board.` };
  return { asked: { ...asked, number: str(order.doc_no) || (r === typed ? asked.number : tidy) }, order };
}

type Write = { method: string; path: string; body: Obj; about: Obj };

/** The writes an order still needs: a date or a status it already has is not written again. */
export function writesFor(asked: Asked, order: Obj): Write[] {
  const base = `/api/scm/delivery-planning/so/${encodeURIComponent(asked.number)}`;
  const about = { customer: str(order.debtor_name), customerDate: str(order.customer_delivery_date).slice(0, 10) };
  return [
    ...(asked.date && (asked.again || str(order.amended_delivery_date).slice(0, 10) !== asked.date) ? [{ method: "PATCH", path: `${base}/schedule`, body: { scheduleDate: asked.date }, about }] : []),
    ...(asked.status && str(order.delivery_message_status) !== asked.status ? [{ method: "PATCH", path: `${base}/fields`, body: { deliveryMessageStatus: asked.status }, about }] : []),
  ];
}

const sittingDate = (row: Obj): string => (isPlain(row.body) ? str(row.body.scheduleDate) : "");
const shown = (v: string): string => v || "(empty)";

/** One line per order, every order, for the chat. */
export function orderLine(o: SittingOrder): string {
  const from = o.date ? o.date.before || (o.customerDate ? `${o.customerDate} (the customer's date)` : "(empty)") : "";
  return [
    `${o.order}${o.customer ? ` ${o.customer.replace(/\s+/g, " ")}` : ""}:`,
    [...(o.date ? [`delivery date ${from} -> ${o.date.after}`] : []), ...(o.status ? [`message status ${shown(o.status.before)} -> ${o.status.after}`] : [])].join("; "),
  ].join(" ");
}

/** The stored card for prepared date and status writes: a bulk change the person reads order by order. */
export function sittingPayload(rows: Parameters<typeof bulkPayload>[0], given: string, company: string | null): Obj {
  const bulk = bulkPayload(rows, given, company);
  const stored = bulkRowsOf(bulk);
  const base = { ...bulk, sitting: true, rows: stored.map((r, i) => (dateWriteBefore(stored, i) >= 0 ? { ...r, ownStamp: true, ownDate: sittingDate(stored[dateWriteBefore(stored, i)]) } : r)) };
  const orders = sittingOrders(base, []);
  const name = given.trim().slice(0, 120) || "Reschedule deliveries";
  const summary = [
    `${name}: ${orders.length} order${orders.length === 1 ? "" : "s"}.`,
    "Risk: high: it is finished only by your own Approve click on the approval list in the ERP",
    ...SITTING_LINES,
    ...orders.map(orderLine),
  ].join("\n");
  return { ...base, title: name, summary };
}

/**
 * propose_reschedule: one card for a scheduler's whole sitting. Each order's delivery date goes through the board's
 * schedule route, the one that also moves its lorry run, and its message status through the fields route. Every
 * write takes the same propose pipeline as propose_change. An order that cannot be done refuses the whole proposal
 * with every such order named, so nobody approves a sitting that quietly lost some (owner 2026-12-25).
 */
export async function proposeReschedule(given: RouteWriteDeps, args: Obj, company: string | null, proposeOne: ProposeOne): Promise<RouteOut> {
  const once = new Map<string, ReturnType<RouteWriteDeps["read"]>>();
  const deps: RouteWriteDeps = {
    ...given,
    read: (path, co) => {
      const key = `${co ?? ""} ${path}`;
      const got = once.get(key) ?? given.read(path, co);
      once.set(key, got);
      return got;
    },
  };
  const list = args.orders;
  if (!Array.isArray(list) || list.length === 0) return refuse("Give orders: a list of {number, date, message_status}.", 400, "no orders");
  if (list.length > RESCHEDULE_MAX) return refuse(`At most ${RESCHEDULE_MAX} orders on one card (got ${list.length}). Send the rest on a second card.`, 400, "too many orders");
  const all = { date: str(args.date), status: str(args.message_status) };
  const asked = list.map((one, i) => askedOf(one, i, all));
  const bad = asked.filter((x): x is string => typeof x === "string");
  const good = asked.filter((x): x is Asked => typeof x !== "string");
  bad.push(...listedTwice(good));
  if (bad.length) return refuse(`Not proposed. Fix these and send the whole list again:\n${bad.join("\n")}`, 400, "bad orders");

  const reads: Read[] = [];
  for (let i = 0; i < good.length; i += READ_AT_ONCE) reads.push(...(await Promise.all(good.slice(i, i + READ_AT_ONCE).map((a) => readOrder(deps, a, company)))));
  const unread = reads.flatMap((r) => ("why" in r ? [r.why] : []));
  if (unread.length) return refuse(`Not proposed. These orders cannot be done; leave them out or correct them, then send the list again:\n${unread.join("\n")}`, 409, "orders unread");
  const found = reads.flatMap((r) => ("why" in r ? [] : [r]));
  const same = listedTwice(found.map((r) => r.asked));
  if (same.length) return refuse(`Not proposed. Fix these and send the whole list again:\n${same.join("\n")}`, 400, "bad orders");
  const writes = found.flatMap((r) => writesFor(r.asked, r.order));
  const already = found.filter((r) => writesFor(r.asked, r.order).length === 0).map((r) => r.asked.number);
  if (!writes.length) return refuse("Nothing to change: every order already has that date and message status. If a lorry run is still on the old day, send the order with again: true.", 409, "nothing to change");

  const { rows, refused } = await prepareRows(deps, writes, company, proposeOne, true, "order");
  if (refused.length) {
    const why = [...new Set(refused.map((r) => `${sittingPart(writes[r.at])?.order ?? ""}: ${r.out.text.replace(/^Row \d+: (Not proposed: )?/, "")}`))];
    return refuse(`Not proposed:\n${why.join("\n")}`, refused[0].out.status, refused[0].out.note);
  }
  const payload = sittingPayload(rows.map((r) => ({ ...r, payload: { ...r.payload, about: writes[r.at].about } })), str(args.title), company);
  const orders = sittingOrders(payload, []).length;
  const target = `${RESCHEDULE_TOOL} ${orders} orders`;
  const confirmationId = await deps.createPending(payload, target, PENDING_TTL_MS);
  return {
    text: JSON.stringify({
      confirmationId,
      expiresInMinutes: PENDING_TTL_MS / 60_000,
      tier: "high",
      orders,
      ...(already.length ? { alreadyDone: already, alreadyDoneNote: "These orders already hold what was asked, so they are not on the card. Their lorry runs were not checked: if one is still on the old day, send that order again with again: true. Tell the person." } : {}),
      summary: chatCard(payload),
      next: "Show this summary to the person, every order, and ask them to confirm. Only call confirm_action after they explicitly say yes. It is high-risk: it then waits for their own Approve on the ERP approval list.",
    }),
    isError: false,
    status: 200,
    note: "",
    target,
  };
}

/** The tool, listed with the other propose tools while the delivery module is switched on. */
export const rescheduleTool = (rule: string, company: Obj, hint: Obj) => ({
  name: RESCHEDULE_TOOL,
  title: "Propose new delivery dates and message statuses for a list of orders (the person approves once)",
  description: `One card for a scheduler's whole sitting on the Delivery Planning board: up to ${RESCHEDULE_MAX} sales orders, each with a new delivery date, a new message status, or both. Use it instead of one propose_delivery_planning per order. date and message_status at the top apply to every order that does not carry its own. The date goes first and moves the lorry run the order is on, as the board does; the status is changed only if the date went through; an order that fails does not stop the others. It sends no WhatsApp message. The date moves the whole sales order: to move only one delivery order of a split order use propose_delivery_planning. ${rule}`,
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Short name for the card, e.g. Move Friday's Klang orders to 9 January" },
      date: { type: "string", description: "YYYY-MM-DD for every order without its own date" },
      message_status: { type: "string", enum: [...HC_MESSAGE_STATUS_VALUES], description: "For every order without its own message_status" },
      orders: {
        type: "array",
        minItems: 1,
        maxItems: RESCHEDULE_MAX,
        items: {
          type: "object",
          properties: { number: { type: "string", description: "SO number, e.g. HC-SO-012916" }, date: { type: "string", description: "YYYY-MM-DD" }, message_status: { type: "string", enum: [...HC_MESSAGE_STATUS_VALUES] }, again: { type: "boolean", description: "Send the date again although the order already has it, so its lorry run moves. Only when a result said the lorry run may not be right." } },
          required: ["number"],
          additionalProperties: false,
        },
      },
      company,
    },
    required: ["orders"],
    additionalProperties: false,
  },
  annotations: hint,
});
