/**
 * report_wrong_answer and the redaction behind the mcp_calls fields question_redacted,
 * metric_ids, error_class and client_version. Owner decision 2026-12-16 (phase 2 brief, track W).
 * Pure: routes/mcp.ts passes the store, the hub settings and fetch; mcp-wrong-answer.test.ts passes fakes.
 */
/** Ticket defaults, owner decision 2026-12-16 (phase 2 brief). One constant each so they are easy to change. */
export const WRONG_ANSWER = {
  system: "HOUZS_ERP",
  systemName: "Houzs ERP",
  ticketType: "bug",
  ticketPriority: "medium",
  sourceKind: "mcp_error",
  perDay: 20,
  module: "mcp",
} as const;

/** How long mcp_calls keeps question_redacted (days); the cron clears older ones. */
export const QUESTION_RETENTION_DAYS = 180;

const QUESTION_MAX = 300;
const VALUE_MAX = 120;
const NOTE_MAX = 1000;
const ID_MAX = 80;
const SAFE_ID = /^[A-Za-z0-9_.:\-]{1,80}$/;

const DATE = /^\d{4}-\d{1,2}-\d{1,2}$/;
const YEAR = /^(?:19|20)\d{2}$/;

/**
 * Secrets and personal numbers out: bearer tokens and API keys, JWTs, long
 * opaque strings, emails, Malaysian IC numbers, passport numbers, and phone,
 * bank and card numbers (any run of 7+ digits with spaces or dashes). Dates
 * stay. Whitespace collapsed, cut to `max` characters.
 */
export function scrubSecrets(input: unknown, max = QUESTION_MAX): string {
  return scrubTokens(input)
    .replace(/\b\d{6}-\d{2}-\d{4}\b/g, "[ic]")
    .replace(/\b[A-Za-z]\d{7,8}\b/g, "[id]")
    .replace(/\+?\d[\d\s-]{5,}\d/g, (m) => (DATE.test(m.trim()) ? m : "[number]"))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/**
 * A reported number (mcp_value / staff_value): the digits stay (they are the
 * point of the report), but tokens, emails, IC numbers and any run of 12+
 * digits (a card or bank account, never an amount) are scrubbed.
 */
export function scrubValue(input: unknown, max = VALUE_MAX): string {
  return scrubTokens(input)
    .replace(/\b\d{6}-\d{2}-\d{4}\b/g, "[ic]")
    .replace(/\d(?:[\s-]?\d){11,}/g, "[number]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function scrubTokens(input: unknown): string {
  const s = typeof input === "string" || typeof input === "number" ? String(input) : "";
  return s
    .normalize("NFKC")
    .replace(/\bBearer\s+\S+/gi, "Bearer [token]")
    .replace(/\b(?:sk|pk|rk|hub|ghp|gho|ghs|github_pat|xox[abprs])[-_][A-Za-z0-9_\-]{6,}/gi, "[token]")
    .replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]+)?/g, "[token]")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]")
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, "[token]");
}

/**
 * The question as mcp_calls keeps it: scrubbed of secrets AND of values (money,
 * counts, any number of 4+ digits except a year), so the log holds what was
 * asked, never what the answer was. At most 300 characters.
 */
export function redactQuestion(input: unknown): string {
  return scrubSecrets(input, 2000)
    .replace(/(?:RM|MYR|USD|SGD|\$)\s?\d[\d,]*(?:\.\d+)?/gi, "[n]")
    .replace(/\d[\d,]*\.\d+|\d{1,3}(?:,\d{3})+|\d{4,}/g, (m) => (YEAR.test(m) ? m : "[n]"))
    .slice(0, QUESTION_MAX);
}

/** The question-like argument of a tool call (question, query, text, term, thing, topic), redacted; "" when none. */
export function questionOf(args: Record<string, unknown>): string {
  for (const k of ["question", "query", "text", "term", "thing", "topic", "q"]) {
    const v = args[k];
    if (typeof v === "string" && v.trim()) return redactQuestion(v);
  }
  return "";
}

/**
 * The reason mcp_calls keeps for a refused call: the tool's own note, else the sentence the person was told, without
 * contact details, figures or quoted values (a name somebody typed); field names stay.
 */
export function noteOrRefusal(note: string, ok: boolean, reply: { type: string; text?: string } | undefined): string {
  if (note || ok) return note;
  const answered = reply?.text ?? "";
  let said: unknown = answered;
  try {
    const v = JSON.parse(answered) as { refused?: unknown; error?: unknown; message?: unknown } | null;
    said = v?.refused ?? v?.error ?? v?.message ?? answered;
  } catch {
    said = answered;
  }
  return redactQuestion(said).replace(/"([^"]*)"/g, (whole, v: string) => (/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(v) ? whole : '"[value]"')).slice(0, 160);
}

/** The kind of failure a call ended in, for mcp_calls.error_class; null when it answered. */
export function errorClassOf(status: number, ok: boolean, note = ""): string | null {
  if (note === "no-guide") return "no_guide";
  if (ok && status < 400) return null;
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "stale";
  if (status === 501) return "not_configured";
  if (status >= 500) return "tool_error";
  if (status >= 400) return "bad_request";
  return "error";
}

/** The MCP client's name/version as the request's User-Agent gives it: printable ASCII, at most 80 characters. */
export function clientVersionOf(userAgent: string | null | undefined): string | null {
  const v = (userAgent ?? "").replace(/[^\x20-\x7E]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return v || null;
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The Malaysia (UTC+8) calendar day of `now`, YYYY-MM-DD. */
export function myDay(now: Date): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

/** sha256(call_id or question | person | Malaysia day): the same report twice a day is one ticket. */
export async function idempotencyKey(callIdOrQuestion: string, personId: string, now: Date): Promise<string> {
  const what = callIdOrQuestion.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  return sha256Hex(`${what}|${personId}|${myDay(now)}`);
}

/** The person filing, from the session. `reporterId` is what the hub keys "my requests" on in this system. */
export type Reporter = { id: string; reporterId: string; name: string; email: string; company: string; department?: string | null };
export type HubConfig = { base: string; key: string };
export type FeedbackRow = {
  id: string;
  callId: string | null;
  kind: "wrong_number";
  metricId: string | null;
  mcpValue: string;
  staffValue: string;
  staffId: string;
  idempotencyKey: string;
  hubTicketCode: string | null;
  status: "filed" | "hub_not_configured" | "hub_failed";
  questionRedacted: string;
};
export type FeedbackStore = {
  countRecent(staffId: string): Promise<number>;
  findFiled(key: string): Promise<{ hubTicketCode: string } | null>;
  insert(row: FeedbackRow): Promise<void>;
};
export type WrongAnswerDeps = {
  reporter: Reporter;
  hub: HubConfig | null;
  store: FeedbackStore;
  fetch: typeof fetch;
  now: Date;
  mcpVersion: string;
  newId: () => string;
  metricDefinition?: (id: string) => string | null;
};
export type WrongAnswerOutcome = {
  ok: boolean;
  status: number;
  text: string;
  structured?: Record<string, unknown>;
  note: string;
  target: string;
  questionRedacted: string;
  metricIds: string[] | null;
};

const str = (v: unknown, max: number): string => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, max) : "");
const headerValue = (v: string | null | undefined): string | null => {
  const t = (v ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 200);
  return t && /^[\x20-\x7E]+$/.test(t) ? t : null;
};

/** The hub request for one report: headers and JSON body. Exported for the smoke test. */
export function buildHubRequest(
  hub: HubConfig,
  reporter: Reporter,
  r: { question: string; callId: string | null; metricId: string | null; definition: string | null; mcpValue: string; staffValue: string; note: string; key: string; mcpVersion: string; at: string },
): { url: string; init: RequestInit & { headers: Record<string, string> } } {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${hub.key}`,
    "Content-Type": "application/json",
    "X-Reporter-Id": reporter.reporterId,
  };
  const person: [string, string | null | undefined][] = [
    ["X-Person-Name", reporter.name],
    ["X-Person-Email", reporter.email],
    ["X-Person-Company", reporter.company],
    ["X-Person-Department", reporter.department],
  ];
  for (const [h, v] of person) {
    const ok = headerValue(v);
    if (ok) headers[h] = ok;
  }
  const what = r.metricId ? `"${r.metricId}"` : "a number";
  const meta = {
    system: WRONG_ANSWER.system,
    company: reporter.company,
    question: r.question,
    call_id: r.callId,
    mcp_version: r.mcpVersion,
    metric_id: r.metricId,
    metric_definition: r.definition,
    mcp_value: r.mcpValue,
    staff_value: r.staffValue,
    staff_id: reporter.id,
    reported_at: r.at,
  };
  const description = [
    `A staff member says the AI Connector's answer is wrong in ${WRONG_ANSWER.systemName}.`,
    `Question: ${r.question}`,
    `AI's number: ${r.mcpValue}`,
    `Staff's number: ${r.staffValue}`,
    r.metricId ? `Metric: ${r.metricId}${r.definition ? ` (${r.definition})` : ""}` : "",
    r.callId ? `MCP call: ${r.callId}` : "",
    r.note ? `Note: ${r.note}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const body = {
    title: `AI answer disagrees with staff: ${what} (${WRONG_ANSWER.systemName})`.slice(0, 200),
    description: description.slice(0, 10_000),
    type: WRONG_ANSWER.ticketType,
    priority: WRONG_ANSWER.ticketPriority,
    module: WRONG_ANSWER.module,
    app_version: `mcp ${r.mcpVersion}`.slice(0, 60),
    reporter_name: (reporter.name || reporter.email || reporter.reporterId).slice(0, 120),
    ...(reporter.email ? { reporter_email: reporter.email } : {}),
    ...(reporter.department ? { reporter_department: reporter.department } : {}),
    source_kind: WRONG_ANSWER.sourceKind,
    idempotency_key: r.key,
    meta,
  };
  return { url: `${hub.base.replace(/\/+$/, "")}/api/v1/sys/tickets`, init: { method: "POST", headers, body: JSON.stringify(body) } };
}

export const WRONG_ANSWER_TOOL = {
  name: "report_wrong_answer",
  title: "Report a wrong AI answer to IT",
  description:
    `Use when a staff member says a number they can see in ${WRONG_ANSWER.systemName} disagrees with the number the AI gave. It files one IT Support ticket (type bug) with the question, the AI's number and the staff member's number, so IT can check the definition or fix the tool. It changes no business data and needs no confirmation; the reporter is the signed-in person. Pass call_id and metric_id when you know them. The same report twice in a day returns the ticket already filed. At most ${WRONG_ANSWER.perDay} reports a person a day.`,
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string", description: "The question the person asked, in their words" },
      call_id: { type: "string", description: "The id of the tool call that gave the number, if known" },
      metric_id: { type: "string", description: "The metric or figure name, e.g. the field the number came from, if known" },
      mcp_value: { type: "string", description: "The number the AI gave" },
      staff_value: { type: "string", description: "The number the staff member sees in the app" },
      note: { type: "string", description: "Where the staff member sees their number (page, filter, date range), optional" },
    },
    required: ["question", "mcp_value", "staff_value"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

const fail = (status: number, text: string, note: string, questionRedacted = "", metricIds: string[] | null = null): WrongAnswerOutcome => ({
  ok: false,
  status,
  text,
  note,
  target: WRONG_ANSWER_TOOL.name,
  questionRedacted,
  metricIds,
});

/** Run report_wrong_answer for the signed-in person. Never throws on a hub failure. */
export async function reportWrongAnswer(deps: WrongAnswerDeps, args: Record<string, unknown>): Promise<WrongAnswerOutcome> {
  const question = scrubSecrets(args.question);
  const mcpValue = scrubValue(str(args.mcp_value, VALUE_MAX));
  const staffValue = scrubValue(str(args.staff_value, VALUE_MAX));
  const note = scrubSecrets(str(args.note, NOTE_MAX), NOTE_MAX);
  const rawCall = str(args.call_id, ID_MAX);
  const rawMetric = str(args.metric_id, ID_MAX);
  const callId = SAFE_ID.test(rawCall) ? rawCall : null;
  const metricId = SAFE_ID.test(rawMetric) ? rawMetric : null;
  const questionRedacted = redactQuestion(question);
  const metricIds = metricId ? [metricId] : null;
  if (!question || !mcpValue || !staffValue) {
    return fail(400, "Give the question, the AI's number (mcp_value) and the number the staff member sees (staff_value).", "missing fields", questionRedacted, metricIds);
  }

  const me = deps.reporter;
  const key = await idempotencyKey(callId ?? question, me.id, deps.now);
  const earlier = await deps.store.findFiled(key);
  if (earlier) {
    return {
      ok: true,
      status: 200,
      text: `Already reported today as IT ticket ${earlier.hubTicketCode}. Nothing new was filed.`,
      structured: { ticket: earlier.hubTicketCode, duplicate: true },
      note: "duplicate",
      target: `${WRONG_ANSWER_TOOL.name} ${earlier.hubTicketCode}`,
      questionRedacted,
      metricIds,
    };
  }
  if ((await deps.store.countRecent(me.id)) >= WRONG_ANSWER.perDay) {
    return fail(429, `You have filed ${WRONG_ANSWER.perDay} wrong-answer reports in the last 24 hours, the limit. Tell IT directly, or try again tomorrow.`, "rate limited", questionRedacted, metricIds);
  }

  const row = (status: FeedbackRow["status"], hubTicketCode: string | null): FeedbackRow => ({
    id: deps.newId(),
    callId,
    kind: "wrong_number",
    metricId,
    mcpValue,
    staffValue,
    staffId: me.id,
    idempotencyKey: key,
    hubTicketCode,
    status,
    questionRedacted,
  });

  if (!deps.hub) {
    await deps.store.insert(row("hub_not_configured", null));
    return fail(
      501,
      `Not filed: IT must set the hub key (IT_HUB_API_KEY_<company>) for ${WRONG_ANSWER.systemName} before wrong-answer reports can reach IT Support. The attempt was logged. Until then, tell IT directly: the question, the AI's number (${mcpValue}) and the number you see (${staffValue}).`,
      "hub key missing",
      questionRedacted,
      metricIds,
    );
  }

  const definition = metricId ? (deps.metricDefinition?.(metricId) ?? null) : null;
  const req = buildHubRequest(deps.hub, me, { question, callId, metricId, definition, mcpValue, staffValue, note, key, mcpVersion: deps.mcpVersion, at: deps.now.toISOString() });
  let code = "";
  let hubStatus = 0;
  try {
    const res = await deps.fetch(req.url, { ...req.init, signal: AbortSignal.timeout(20_000) });
    hubStatus = res.status;
    const body = (await res.json()) as { code?: unknown } | null;
    if (res.ok && typeof body?.code === "string") code = body.code.slice(0, 40);
  } catch (e) {
    console.warn("[mcp] report_wrong_answer: hub unreachable:", scrubSecrets(e instanceof Error ? e.message : String(e), 200));
  }
  if (!code) {
    await deps.store.insert(row("hub_failed", null));
    return fail(502, "IT Support could not be reached, so the report was not filed. Try again in a few minutes (the same report will not be filed twice).", `hub failed${hubStatus ? ` ${hubStatus}` : ""}`, questionRedacted, metricIds);
  }
  await deps.store.insert(row("filed", code));
  return {
    ok: true,
    status: 200,
    text: `Filed as IT ticket ${code}. IT will check the number; the person can follow it under IT Support in the ERP.`,
    structured: { ticket: code, duplicate: hubStatus === 200 },
    note: "filed",
    target: `${WRONG_ANSWER_TOOL.name} ${code}`,
    questionRedacted,
    metricIds,
  };
}
