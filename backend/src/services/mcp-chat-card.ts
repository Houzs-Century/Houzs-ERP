import { fieldText, fieldWords, plainText, valueText } from "../../../shared/src/lib/ai-approval-words";
import { fmtDate, fmtDateTime } from "../scm/shared/format";
import { approvalPairs, splitPairs } from "./mcp-approvals";
import { arrowSafe } from "./mcp-route-writes";
import { actionTitle } from "./mcp-action-titles";
import { matchRoute } from "./mcp-route-catalog";
import { JOB_PARTIAL_LINES, undoNote } from "./mcp-bulk";
import { SITTING_LINES } from "./mcp-reschedule";
import { sittingOrders } from "./mcp-sitting";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export const NOTHING_SAVED = "Nothing is saved yet. Say yes here to save it.";
export const NOTHING_SAVED_HIGH = "Nothing is saved yet. Say yes here to send it to your approval list, then open AI Connector, Approvals in the ERP and click Approve.";
export const WAITING_FOR_APPROVE = "Nothing is saved yet. Open AI Connector, Approvals in the ERP and click Approve.";

const NOISE = /^(?:- )?(?:version|updated_at|updatedAt|row_version|created_at|createdAt): /;
const TYPED = /(name|remark|note|reason|title|subject|message|description|address|comment|text|body)s?$/i;
const PERMISSION = /\b[a-z_]+(?:\.[a-z_*]+)+\b/g;

const dates = (t: string): string =>
  t
    .replace(/(?<![\w-])\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?(?![\w-])/g, (d) => fmtDateTime(d))
    .replace(/(?<![\w-])\d{4}-\d\d-\d\d(?![\w-])/g, (d) => fmtDate(d));

const prose = (t: string): string => {
  const clean = dates(plainText(t).replace(/ \(#\d+(?=[,)])[^)]*\)/g, ""));
  return /^(Permissions|Position:)/.test(clean) ? clean.replace(PERMISSION, (p) => p.replace(/[._]/g, " ")) : clean;
};

const value = (key: string, v: string): string => (v === "" ? "(empty)" : /^["(]/.test(v) ? v : dates(valueText(key, v)));

const rank = (key: string): number => {
  if (/(^|_)(number|no|code|sku)$|No$|Number$|Code$/.test(key)) return 0;
  if (/name|title/i.test(key)) return 1;
  if (/date|_at$|At$/i.test(key)) return 2;
  if (/sen$|centi$|amount|total|price|qty/i.test(key)) return 3;
  return /status|stage/i.test(key) ? 4 : 5;
};

const quoted = (field: string, text: string): string => {
  const key = field.split(" > ").at(-1) ?? field;
  return TYPED.test(key) && text && !/^["(]/.test(text) && !text.includes("\n") ? `"${text}"` : text;
};

const KEYED = /^(- )?([a-z][A-Za-z0-9_]*): (.*)$/;

function keyed(key: string, rest: string): string {
  const arrow = rest.split(" -> ");
  return `${fieldText(key)}: ${arrow.map((v) => quoted(key, value(key, v))).join(" -> ")}`;
}

const rowCells = (line: string): string =>
  line
    .slice(2)
    .split(/; (?=[A-Za-z_][A-Za-z0-9_ ]*: )/)
    .map((c) => {
      const m = KEYED.exec(c);
      return m ? keyed(m[2], m[3]) : prose(c);
    })
    .join("; ");

/** A stored card's own lines, in words: no codes, no field keys, what the person typed left as it was. */
export function noteWords(given: readonly string[]): string[] {
  const out: string[] = [];
  let rows = false;
  let run: { rank: number; line: string }[] = [];
  const flush = (): void => {
    out.push(...[...run].sort((a, b) => a.rank - b.rank).map((r) => r.line));
    run = [];
  };
  for (const line of given) {
    if (NOISE.test(line)) continue;
    if (line.startsWith("| ")) {
      flush();
      out.push(rows ? `| ${rowCells(line)}` : line);
      continue;
    }
    rows = /: \d+ rows?$/.test(line);
    const header = /^- Header (\S+): (.*)$/.exec(line);
    const record = /^Record #\d+: (.*)$/.exec(line);
    const access = /^- ([a-z][\w-]*(?:\.[\w-]+)+): (.*)$/.exec(line);
    const field = KEYED.exec(line);
    if (field) {
      if (field[3] !== "(empty)") run.push({ rank: rank(field[2]), line: keyed(field[2], field[3]) });
      continue;
    }
    flush();
    if (header) out.push(keyed(header[1], header[2]));
    else if (record) out.push(...noteWords(record[1].split(/; (?=[A-Za-z_][A-Za-z0-9_]*: )/)));
    else if (access) out.push(`${fieldWords(access[1].replace(/[.-]/g, "_"))}: ${access[2]}`);
    else if (/^[a-z][A-Za-z0-9_]*:$/.test(line)) out.push(`${fieldWords(line.slice(0, -1))}:`);
    else {
      const rowsHead = /^([a-z][A-Za-z0-9_]*): (none|\d+ rows?)$/.exec(line);
      out.push(rowsHead ? `${fieldWords(rowsHead[1])}: ${rowsHead[2]}` : prose(line));
    }
  }
  flush();
  if (out.at(-1)?.endsWith("as the ERP holds it now:")) out.pop();
  return out;
}

function ownLines(payload: Obj, summary: string, headline: string): string[] {
  const [, ...rest] = summary.split("\n");
  const pairs = new Set(splitPairs(payload).all.map((p) => `- ${p.field}: ${arrowSafe(p.before)} -> ${arrowSafe(p.after)}`));
  const out: string[] = [];
  let changes = false;
  for (const line of rest) {
    if (changes && line.startsWith("- ")) continue;
    changes = line === "Changes:";
    if (changes || /^(Company|Module): |^No fields: /.test(line) || pairs.has(line)) continue;
    const record = /^Record: (.*)$/.exec(line);
    if (record && (record[1].includes("(not shown)") || record[1].split(" ").every((w) => headline.includes(w)))) continue;
    out.push(line);
  }
  return out;
}

/** The action and the record, by number and name. */
export function headlineOf(payload: Obj): string {
  if (typeof payload.headline === "string" && payload.headline) return payload.headline;
  const first = str(payload.summary).split("\n")[0];
  const method = str(payload.method);
  const hit = matchRoute(method, str(payload.path));
  if (first && !/^(POST|PUT|PATCH|DELETE) \//.test(first)) return prose(first);
  return hit ? actionTitle(method, hit.route.path, "", obj(payload.body), null, hit.params) : prose(first) || "A change in the ERP";
}

/** One line per field sent: the screen's own label, old -> new. */
export function fieldLines(payload: Obj): string[] {
  return approvalPairs(payload).map((p) => {
    const label = fieldText(p.field);
    const after = quoted(p.field, value(p.field, p.after));
    if (p.before === "(new record)" || p.before === "(your decision)" || p.before === "(not shown)") return `${label}: ${after}`;
    return `${label}: ${quoted(p.field, value(p.field, p.before))} -> ${after}`;
  });
}

const NAMES_SHOWN = 8;

/** The one line for the fields a change sends without altering them; none when a removal card lists the record itself. */
export function staysLines(payload: Obj): string[] {
  if (typeof payload.removalPin === "string") return [];
  const { changed, same } = splitPairs(payload);
  if (!same.length) return [];
  const more = same.length - NAMES_SHOWN;
  const names = `${same.slice(0, NAMES_SHOWN).map((f) => fieldText(f)).join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
  return [changed.length ? `Stays the same: ${names}` : `Nothing would change. Stays the same: ${names}`];
}

const companyLine = (payload: Obj, summary: string): string => summary.split("\n").find((l) => l.startsWith("Company: ")) ?? `Company: ${str(payload.company) || "your current company"}`;

const bare = (l: string): string => l.replace(/"/g, "").toLowerCase();

function notesAndFields(payload: Obj, summary: string): { notes: string[]; fields: string[] } {
  const fields = typeof payload.removalPin === "string" ? [] : fieldLines(payload);
  const said = new Set(fields.map(bare));
  return { fields: [...fields, ...staysLines(payload)], notes: noteWords(ownLines(payload, summary, headlineOf(payload))).filter((l) => !said.has(bare(l))) };
}

function bodyOfCard(payload: Obj, summary: string): string[] {
  const { notes, fields } = notesAndFields(payload, summary);
  return [...notes, ...fields, ...list(payload.effects)];
}

function blocksOf(summary: string): string[] {
  const blocks: string[][] = [];
  let open = false;
  for (const line of summary.split("\n")) {
    if (/^(Row|Step) \d+: /.test(line)) {
      blocks.push([line.replace(/^(Row|Step) \d+: /, "")]);
      open = true;
    } else if (open && line.startsWith("  ")) blocks[blocks.length - 1].push(line.slice(2));
    else open = false;
  }
  return blocks.map((b) => b.join("\n"));
}

const uploadLine = (line: string): string => line.replace(/\((image\/[\w.+-]+|application\/pdf|[\w.+-]+\/[\w.+-]+), /, (_m, mime: string) => `(${mime.startsWith("image/") ? "photo" : mime === "application/pdf" ? "PDF" : "file"}, `);

function sittingLines(payload: Obj): string[] {
  const day = (d: string): string => (d ? dates(d) : "(empty)");
  return sittingOrders(payload, []).map((o) => {
    const from = o.date ? (o.date.before ? day(o.date.before) : o.customerDate ? `${day(o.customerDate)} (the customer's date)` : "(empty)") : "";
    const parts = [
      ...(o.date ? [`delivery date ${from} -> ${day(o.date.after)}`] : []),
      ...(o.status ? [`message status ${value("status", o.status.before)} -> ${value("status", o.status.after)}`] : []),
    ];
    return `${o.order}${o.customer ? ` "${o.customer.replace(/\s+/g, " ")}"` : ""}: ${parts.join("; ")}`;
  });
}

/** What the chat shows for a waiting change, built from the stored card. The stored text itself is left as it is. */
export function chatCard(payload: Obj, filed = false): string {
  const summary = str(payload.summary);
  const closing = filed ? WAITING_FOR_APPROVE : payload.tier === "high" ? NOTHING_SAVED_HIGH : NOTHING_SAVED;
  if (payload.upload) {
    const file = summary.split("\n").filter((l) => l.startsWith("File: ")).map(uploadLine);
    return [prose(summary.split("\n")[0]), companyLine(payload, summary), ...file, closing].join("\n");
  }
  if (payload.bulk !== true) return [headlineOf(payload), companyLine(payload, summary), ...bodyOfCard(payload, summary), closing].join("\n");
  const rows = Array.isArray(payload.rows) ? payload.rows.map(obj) : [];
  const name = str(payload.title);
  if (payload.sitting === true) {
    const orders = sittingLines(payload);
    return [`${name || "Reschedule deliveries"}: ${orders.length} order${orders.length === 1 ? "" : "s"}`, companyLine(payload, summary), ...SITTING_LINES, ...orders, closing].join("\n");
  }
  const job = payload.job === true;
  const word = job ? "Step" : "Row";
  const title = job ? `One piece of work in ${rows.length} steps` : `Bulk change of ${rows.length} records`;
  const blocks = blocksOf(summary);
  return [
    name && !/^\d+ /.test(name) ? `${title}: ${name}` : title,
    companyLine(payload, `Company: ${str(payload.company) || "your current company"}`),
    ...(job ? JOB_PARTIAL_LINES : ["Each row is checked again when you approve: a row whose record changed since is skipped, the rest still run, and every row is logged on its own."]),
    ...blocks.flatMap((block, i) => {
      const row = rows[i] ?? {};
      return [`${word} ${i + 1}: ${headlineOf(row)}${job ? undoNote(row) : ""}`, ...bodyOfCard(row, block).map((l) => `  ${l}`)];
    }),
    ...(rows.length > blocks.length ? [`and ${rows.length - blocks.length} more rows. The approval page lists every one of them and downloads them as Excel.`] : []),
    closing,
  ].join("\n");
}

/** The lines the approval page shows under a single change: the same words as the chat, without the field lines it draws itself. */
export function pageLines(payload: Obj, summary: string): string[] {
  return [...summary.split("\n").filter((l) => l.startsWith("Company: ")).slice(0, 1), ...notesAndFields(payload, summary).notes, ...staysLines(payload), ...list(payload.effects)];
}

const ROUTE_WORDS: Record<string, string> = {
  "bad method": "The AI sent a request the ERP cannot read. Ask it to try again.",
  "bad path": "The AI sent a request the ERP cannot read. Ask it to try again.",
  "bad path param": "The AI sent a request the ERP cannot read. Ask it to try again.",
  "unknown route": "Not proposed: the ERP has no such action through the AI. Ask the AI to look up what it can do.",
  "ambiguous route": "The AI cannot tell which action this is. Do it in the ERP.",
};

const WRONG_FIELDS = /^This route does not read ([^."]+)\. Fields it takes: /;

/** A name the AI spelled its own way reads the same as the right one, so listing both to a person says nothing. */
function wrongFieldWords(text: string): string | null {
  const names = WRONG_FIELDS.exec(text)?.[1]?.split(", ").map((k) => fieldWords(k).toLowerCase());
  if (!names) return null;
  return `The AI sent ${[...new Set(names)].join(", ")} in a form the ERP cannot read. Nothing was changed. The AI can correct it and ask again.`;
}

const CODE = /(?<![\w@./-])(?:[a-z][a-z0-9]*(?:_[a-zA-Z0-9]+)+|[a-z]+[A-Z][A-Za-z0-9]*)(?![\w@-]|\.[a-z])/g;
const QUOTED = /("(?:[^"\\]|\\.)*")/;

/** A refusal or a result as a person reads it: no addresses, field keys or status numbers. What was typed, in quotes, is left alone. */
export function inPlainWords(text: string): string {
  return text
    .replace(/\s*\((?:GET|POST|PUT|PATCH|DELETE) \/api[^)]*\)/g, "")
    .replace(/\s*\((?:propose_\w+(?:, )?)+\)/g, "")
    .replace(/ Send \w+: (?:true|false|"[^"]*")\./g, "")
    .split(QUOTED)
    .map((part, i) => (i % 2 ? part : prose(part).replace(/\bHTTP (\d{3})\b/g, "an ERP error").replace(CODE, (k) => fieldWords(k).toLowerCase()).replace(/ on this route\b/g, "").replace(/\bThis route\b/g, "This action").replace(/\bthis route\b/g, "this action")))
    .join("");
}

/** What the chat is handed for a route change: the words for the person, and the codes beside them for the AI. */
export function handOff(o: { text: string; isError: boolean; note: string }): { text: string; assistant: string | null } {
  if (o.text.startsWith("{")) return { text: o.text, assistant: null };
  const text = (o.isError && (ROUTE_WORDS[o.note] ?? wrongFieldWords(o.text))) || inPlainWords(o.text);
  return { text, assistant: o.isError && text !== o.text ? JSON.stringify({ forTheAssistantOnly: { code: o.note, detail: o.text } }) : null };
}
