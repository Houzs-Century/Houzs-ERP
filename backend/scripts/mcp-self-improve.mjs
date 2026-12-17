#!/usr/bin/env node
// ---------------------------------------------------------------------------
// AI connector self-improvement loop, run weekly by
// .github/workflows/mcp-self-improve.yml (ported from Hookka's
// scripts/mcp-self-improve.mjs). PR only: it never merges, never deploys, never
// touches a database and never writes to production.
//
//   1. Read (read-only) the wrong-answer tickets report_wrong_answer filed
//      (IT hub GET /api/v1/sys/tickets?source_kind=mcp_error&since=) and, when
//      IT has issued its dedicated read-only token, the question log's
//      "no guide" questions (GET /api/mcp-admin/admin/overview).
//   2. Ask Claude to draft metric aliases, new golden-exam questions for
//      metric_definition, and glossary entries.
//   3. Keep only the drafts that pass the checks below. Aliases and exam
//      questions are applied; glossary entries are suggestions in the PR body.
//   4. Only when the exam score does not drop and tsc + the light tests pass,
//      open a DRAFT PR for human review.
//
// The repository is PUBLIC: nothing from a ticket is committed, logged or put
// in the PR body as is. An exam question or alias is made only of words the
// metric registry and the glossary already use (names become ZZTEST); a
// glossary suggestion may not carry a figure, an email, a link or a word from a
// ticket; logs print counts only. Claude sees each ticket's question, metric id
// and the two values, never who reported it.
//
// Until IT sets the secrets the run prints "not available yet" and exits 0:
//   ANTHROPIC_API_KEY, IT_HUB_URL, IT_HUB_API_KEY   required
//   HOUZS_API_URL, HOUZS_QUESTION_LOG_TOKEN         optional (dedicated read-only token)
//   MCP_SELF_IMPROVE_PR_TOKEN                       optional (opens the PR so CI runs)
//   MCP_SELF_IMPROVE_MODEL                          optional (default claude-sonnet-5-5)
// ---------------------------------------------------------------------------
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REQUIRED_SECRETS = ["ANTHROPIC_API_KEY", "IT_HUB_URL", "IT_HUB_API_KEY"];
export const DEFAULT_MODEL = "claude-sonnet-5-5";
export const LABELS = ["mcp-self-improve", "needs-human-review"];
export const SYSTEM = "HOUZS_ERP";
const MAX_CASES = 15;
const MAX_ALIASES = 20;
const MAX_GLOSSARY = 8;
const BACKEND = fileURLToPath(new URL("..", import.meta.url));
const P = (rel) => join(BACKEND, rel);
const FILES = ["mcp/metrics.json", "mcp/golden/cases.jsonl", "mcp/golden/baseline.json"];
export const NOT_DEFINED = "not defined in Houzs ERP";

/** Required secrets that are missing (empty counts as missing). */
export const missingSecrets = (env) => REQUIRED_SECRETS.filter((k) => !String(env[k] ?? "").trim());

/** The model to draft with: MCP_SELF_IMPROVE_MODEL, else the default. */
export const modelOf = (env) => String(env.MCP_SELF_IMPROVE_MODEL ?? "").trim() || DEFAULT_MODEL;

const arr = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const short = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** The tickets from a hub reply ([...], {data: [...]}, {tickets: [...]}, {data: {tickets}}), this system's only, reduced to what Claude needs: no reporter, no ids. */
export function extractTickets(body) {
  const b = obj(body);
  const list = Array.isArray(body) ? body : arr(b.data).length ? b.data : arr(b.tickets).length ? b.tickets : arr(obj(b.data).tickets);
  return list
    .map((t) => obj(obj(t).meta))
    .filter((m) => !m.system || m.system === SYSTEM)
    .map((m) => ({ question: short(m.question, 300), metric_id: short(m.metric_id, 80), ai_value: short(m.mcp_value, 120), staff_value: short(m.staff_value, 120) }))
    .filter((t) => t.question);
}

/** The question log's "no guide" questions from GET /api/mcp-admin/admin/overview. */
export function extractNoGuide(body) {
  return arr(obj(obj(body).data ?? body).noGuide)
    .map((g) => ({ tool: short(obj(g).tool, 40), question: short(obj(g).question, 300), times: Number(obj(g).times ?? obj(g).count) || 1 }))
    .filter((g) => g.question);
}

const BAD_TEXT = /\d{3,}|RM\s?\d|[^\s@]+@[^\s@]+\.[^\s@]+|https?:\/\/|www\./i;
const EN_WORD = /[a-z][a-z'-]*/g;
const CJK_RUN = /[㐀-鿿]+/g;
const STOP_EN = "a an and are as at by can compare compared current did do does far for from give how in is it last many me mean means much my number of on or our per rate show so tell than that the this to today total vs was we were what which with year month quarter week day days so-far average count".split(" ");
const STOP_ZH = ["这个月", "上个月", "本月", "上月", "今年", "去年", "本季", "上季", "多少", "是什么", "怎么算", "怎么", "什么", "我们", "公司", "总共", "一共", "现在", "目前", "的", "了", "吗", "呢", "有", "是", "多", "少"];

/** Every word the registry, the metric matcher (its Chinese terms) and the glossary already use: the only words a drafted question or alias may carry. */
export function vocabulary(registry, glossaryText, metricsText = "") {
  const text = `${JSON.stringify(registry)} ${glossaryText} ${metricsText}`.toLowerCase();
  return { en: new Set([...(text.match(EN_WORD) ?? []), ...STOP_EN]), zh: text.match(CJK_RUN)?.join("|") ?? "" };
}

/** A drafted question or alias is safe for a public repo when, with ZZTEST placeholders taken out, every word is registry / glossary vocabulary. No figure, no email, no link. */
export function safeText(q, vocab) {
  const s = short(q, 200);
  if (!s || BAD_TEXT.test(s)) return false;
  let rest = s.replace(/\bZZTEST[\w-]*/g, " ").toLowerCase();
  for (const w of STOP_ZH) rest = rest.split(w).join(" ");
  if (!/[a-z㐀-鿿]/.test(rest)) return false;
  if ((rest.match(EN_WORD) ?? []).some((w) => !vocab.en.has(w))) return false;
  return (rest.match(CJK_RUN) ?? []).every((run) => vocab.zh.includes(run));
}

/** Capitalised words and long tokens a ticket used: none may reach a glossary suggestion. */
export function ticketWords(tickets) {
  const out = new Set();
  for (const t of tickets) for (const w of `${t.question} ${t.ai_value} ${t.staff_value}`.match(/[A-Za-z][A-Za-z0-9-]{2,}/g) ?? []) if (/^[A-Z]/.test(w) || w.length > 12) out.add(w.toLowerCase());
  return out;
}

/** Keep the drafts that pass the checks; the reasons for the rest (reasons only, never the text). */
export function validateProposal(p, ctx) {
  const { metricIds, existingQuestions, vocab, glossaryTerms, ticketVocab } = ctx;
  const dropped = [];
  const seen = new Set([...existingQuestions].map((q) => q.toLowerCase()));
  const cases = [];
  for (const c of arr(obj(p).cases).slice(0, MAX_CASES * 2)) {
    const question = short(obj(c).question, 200);
    const expect = obj(c).expect;
    if (!["metric", "not_defined"].includes(expect)) { dropped.push("case: bad expect"); continue; }
    if (!safeText(question, vocab)) { dropped.push("case: question not plain registry vocabulary"); continue; }
    if (seen.has(question.toLowerCase())) { dropped.push("case: already in the exam"); continue; }
    if (expect === "metric" && !metricIds.has(obj(c).metric_id)) { dropped.push("case: unknown metric id"); continue; }
    seen.add(question.toLowerCase());
    cases.push({ question, expect, metric_id: expect === "metric" ? obj(c).metric_id : null });
    if (cases.length >= MAX_CASES) break;
  }
  const aliases = [];
  for (const a of arr(obj(p).aliases).slice(0, MAX_ALIASES * 2)) {
    const alias = short(obj(a).alias, 60).toLowerCase();
    if (!metricIds.has(obj(a).metric_id) || !safeText(alias, vocab)) { dropped.push("alias: unknown metric or not plain vocabulary"); continue; }
    aliases.push({ metric_id: obj(a).metric_id, alias });
    if (aliases.length >= MAX_ALIASES) break;
  }
  const glossary = [];
  for (const g of arr(obj(p).glossary).slice(0, MAX_GLOSSARY * 2)) {
    const term = short(obj(g).term, 40);
    const definition = short(obj(g).definition, 600);
    const keywords = arr(obj(g).keywords).map((k) => short(k, 40)).filter(Boolean).slice(0, 8);
    const all = `${term} ${definition} ${keywords.join(" ")}`;
    const words = (all.match(/[A-Za-z][A-Za-z0-9-]{2,}/g) ?? []).map((w) => w.toLowerCase());
    if (!term || glossaryTerms.has(term.toLowerCase())) { dropped.push("glossary: empty or already a term"); continue; }
    if (definition.length < 40 || BAD_TEXT.test(all)) { dropped.push("glossary: too short or a figure / email / link"); continue; }
    if (words.some((w) => ticketVocab.has(w) && !vocab.en.has(w))) { dropped.push("glossary: carries a word from a ticket"); continue; }
    glossary.push({ term, keywords, definition });
    if (glossary.length >= MAX_GLOSSARY) break;
  }
  return { cases, aliases, glossary, dropped };
}

/** Exam cases for the kept questions, numbered after the last erp-N case (ids never change). */
export function buildCases(kept, existing) {
  let n = Math.max(0, ...existing.map((c) => Number(/^erp-(\d+)$/.exec(c.id)?.[1] ?? 0)));
  return kept.map((k) => {
    const expect =
      k.expect === "metric"
        ? [{ path: "matched", equals: true }, { path: "metrics.0.id", equals: k.metric_id }]
        : [{ path: "matched", equals: false }, { path: "answer", contains: NOT_DEFINED }];
    return { id: `erp-${++n}`, principal: "admin", tool: "metric_definition", args: { question: k.question }, question: k.question, expect, ...(k.expect === "metric" ? {} : { note: "no-guide" }) };
  });
}

/** The registry with the new aliases (no duplicates). */
export function applyAliases(registry, aliases) {
  const out = structuredClone(registry);
  let added = 0;
  for (const a of aliases) {
    const m = out.metrics.find((x) => x.id === a.metric_id);
    if (!m) continue;
    m.aliases = m.aliases ?? [];
    if (m.aliases.some((x) => x.toLowerCase() === a.alias)) continue;
    m.aliases.push(a.alias);
    added++;
  }
  return { registry: out, added };
}

/** The glossary's existing terms and aliases (lower case), read from the source as text. */
export function glossaryTermsOf(src) {
  return new Set([...src.matchAll(/\bterm: "([^"]+)"/g)].map((m) => m[1].toLowerCase()));
}

/** The PR branch: unique per run (run id + attempt). */
export function branchName(today, env = process.env) {
  const runId = String(env.GITHUB_RUN_ID ?? "").replace(/\D/g, "") || String(Date.now());
  const attempt = String(env.GITHUB_RUN_ATTEMPT ?? "").replace(/\D/g, "");
  return `auto/mcp-self-improve-${today}-${runId}${attempt ? `-${attempt}` : ""}`;
}

/** The environment every child process gets unless one is given: no secrets, no tokens. */
export function minimalEnv(src = process.env, extra = {}) {
  const keep = ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "TZ", "CI", "USER", "SHELL", "NODE_VERSION", "RUNNER_TEMP", "RUNNER_TOOL_CACHE"];
  const out = {};
  for (const k of keep) if (src[k] !== undefined) out[k] = src[k];
  return { ...out, HUSKY: "0", ...extra };
}

/** The draft request's JSON schema (structured output). */
export const PROPOSAL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["aliases", "cases", "glossary"],
  properties: {
    aliases: { type: "array", items: { type: "object", additionalProperties: false, required: ["metric_id", "alias", "why"], properties: { metric_id: { type: "string" }, alias: { type: "string" }, why: { type: "string" } } } },
    cases: { type: "array", items: { type: "object", additionalProperties: false, required: ["question", "expect", "metric_id", "why"], properties: { question: { type: "string" }, expect: { type: "string", enum: ["metric", "not_defined"] }, metric_id: { type: ["string", "null"] }, why: { type: "string" } } } },
    glossary: { type: "array", items: { type: "object", additionalProperties: false, required: ["term", "keywords", "definition", "why"], properties: { term: { type: "string" }, keywords: { type: "array", items: { type: "string" } }, definition: { type: "string" }, why: { type: "string" } } } },
  },
};

/** The PR body: counts, the kept aliases / questions (registry vocabulary only) and the glossary suggestions. */
export function prBody({ tickets, noGuide, since, model, before, after, oldTotal, total, added, kept, newCases }) {
  const failingNew = Math.max(0, newCases.length - (after - before));
  return [
    "## AI connector self-improvement (draft for human review)",
    `From ${tickets} wrong-answer report(s) and ${noGuide} unanswered question(s) since ${since}. Drafted by ${model}; checked by the golden exam, tsc and the light tests. **Review before merging. Never auto-merge.**`,
    "",
    `- Exam: ${before}/${oldTotal} -> ${after}/${total}.${failingNew ? ` ${failingNew} new case(s) fail today: they are the wrong answers still to fix.` : ""}`,
    `- Metric aliases added (backend/mcp/metrics.json): ${added}`,
    ...kept.aliases.map((a) => `  - \`${a.metric_id}\`: "${a.alias}"`),
    `- New exam questions (backend/mcp/golden/cases.jsonl): ${newCases.length}`,
    ...newCases.map((c) => `  - ${c.id}: "${c.question}" (${c.expect[1].equals ?? "not defined"})`),
    `- Glossary suggestions (not applied; add to backend/src/services/mcp-howto-glossary.ts if right): ${kept.glossary.length}`,
    ...kept.glossary.map((g) => `  - **${g.term}** (${g.keywords.join(", ")}): ${g.definition}`),
    "",
    "Nothing from a report is copied here: questions and aliases use registry vocabulary only.",
    "",
    "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
  ].join("\n");
}

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: BACKEND, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", maxBuffer: 64 << 20, env: minimalEnv(), ...opts });
const summary = (line) => {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`, { flag: "a" });
};

async function getJson(url, token) {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** The exam score (cases with nothing bad) with the current files. */
function examScore() {
  const dump = join(mkdtempSync(join(tmpdir(), "mcp-exam-")), "dump.json");
  try {
    sh("npx", ["vitest", "run", "--config", "vitest.light.config.mts", "tests/mcpExam.test.ts"], { env: minimalEnv(process.env, { MCP_EXAM_DUMP: dump }) });
  } catch {
    // A failing exam still writes the dump; the score decides.
  }
  return Object.values(JSON.parse(readFileSync(dump, "utf8"))).filter((x) => !arr(obj(x).bad).length).length;
}

export async function main(env = process.env) {
  const missing = missingSecrets(env);
  if (missing.length) {
    summary(`mcp-self-improve: not available yet, secret(s) not set: ${missing.join(", ")}. Nothing changed. IT adds them in the repository settings (see the workflow header).`);
    return 0;
  }
  const days = Math.max(1, Math.min(90, Number(env.MCP_SELF_IMPROVE_DAYS) || 7));
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const hub = env.IT_HUB_URL.trim().replace(/\/+$/, "");
  let tickets = [];
  try {
    tickets = extractTickets(await getJson(`${hub}/api/v1/sys/tickets?source_kind=mcp_error&since=${encodeURIComponent(since)}`, env.IT_HUB_API_KEY.trim()));
  } catch (e) {
    summary(`mcp-self-improve: could not read the wrong-answer tickets (${e.message}). Nothing changed.`);
    return 0;
  }
  let noGuide = [];
  if (String(env.HOUZS_API_URL ?? "").trim() && String(env.HOUZS_QUESTION_LOG_TOKEN ?? "").trim()) {
    try {
      noGuide = extractNoGuide(await getJson(`${env.HOUZS_API_URL.trim().replace(/\/+$/, "")}/api/mcp-admin/admin/overview`, env.HOUZS_QUESTION_LOG_TOKEN.trim()));
    } catch (e) {
      summary(`mcp-self-improve: question log not read (${e.message}); wrong-answer tickets only.`);
    }
  } else summary("mcp-self-improve: question log not available yet (IT has not issued its read-only token); wrong-answer tickets only.");
  summary(`mcp-self-improve: ${tickets.length} wrong-answer ticket(s), ${noGuide.length} no-guide question(s) since ${since.slice(0, 10)}.`);
  if (!tickets.length && !noGuide.length) {
    summary("mcp-self-improve: nothing to learn from. Nothing changed.");
    return 0;
  }

  const registry = JSON.parse(readFileSync(P("mcp/metrics.json"), "utf8"));
  const casesText = readFileSync(P("mcp/golden/cases.jsonl"), "utf8");
  const cases = casesText.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const baseline = JSON.parse(readFileSync(P("mcp/golden/baseline.json"), "utf8"));
  const glossaryText = readFileSync(P("src/services/mcp-howto-glossary.ts"), "utf8");
  const model = modelOf(env);

  const prompt = [
    "You improve the Houzs ERP AI connector so it answers people's number questions correctly. Below are its metric registry, how metric_definition routes a question, its glossary terms, and this week's wrong-answer reports and unanswered questions.",
    "Draft: (1) at most 20 aliases (short phrases people use) for existing metric ids; (2) at most 15 new exam questions for metric_definition, each with what it must return: a metric id, or not_defined (a company KPI Houzs ERP does not register); (3) at most 8 glossary entries (term, keywords, a plain definition) for ERP words people asked about that the glossary lacks.",
    "Rules: the repository is public. Never copy a name, customer, supplier, person, document number, figure or email from a report. Write exam questions and aliases only with words the registry already uses (English or Chinese); where a name matters write ZZTEST instead. Only use metric ids from the registry. Leave a list empty when you have nothing solid.",
    `METRICS:\n${JSON.stringify(registry.metrics.map((m) => ({ id: m.id, label: m.label, aliases: m.aliases ?? [] })))}`,
    `GLOSSARY TERMS:\n${JSON.stringify([...glossaryTermsOf(glossaryText)])}`,
    `WRONG-ANSWER REPORTS:\n${JSON.stringify(tickets.slice(0, 200))}`,
    `UNANSWERED QUESTIONS:\n${JSON.stringify(noGuide.slice(0, 200))}`,
  ].join("\n\n");
  let parsed;
  try {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY.trim() });
    const response = await client.messages.create({
      model,
      max_tokens: 16000,
      output_config: { format: { type: "json_schema", schema: PROPOSAL_SCHEMA } },
      messages: [{ role: "user", content: prompt }],
    });
    const text = response.content.find((b) => b.type === "text")?.text;
    if (response.stop_reason === "refusal" || !text) {
      summary(`mcp-self-improve: no usable draft (stop_reason ${response.stop_reason}). Nothing changed.`);
      return 0;
    }
    parsed = JSON.parse(text);
  } catch (e) {
    summary(`mcp-self-improve: the draft request failed (${e?.constructor?.name ?? "error"} ${e?.status ?? ""}). Nothing changed.`);
    return 0;
  }

  const vocab = vocabulary(registry, glossaryText, readFileSync(P("src/services/mcp-metrics.ts"), "utf8"));
  const kept = validateProposal(parsed, {
    metricIds: new Set(registry.metrics.map((m) => m.id)),
    existingQuestions: new Set(cases.map((c) => String(c.question ?? obj(c.args).question ?? "")).filter(Boolean)),
    vocab,
    glossaryTerms: glossaryTermsOf(glossaryText),
    ticketVocab: ticketWords(tickets),
  });
  summary(`mcp-self-improve: kept ${kept.cases.length} case(s), ${kept.aliases.length} alias(es), ${kept.glossary.length} glossary suggestion(s); dropped ${kept.dropped.length}.`);
  if (!kept.cases.length && !kept.aliases.length && !kept.glossary.length) {
    summary("mcp-self-improve: no draft passed the checks. Nothing changed.");
    return 0;
  }

  const before = examScore();
  const { registry: reg2, added } = applyAliases(registry, kept.aliases);
  writeFileSync(P("mcp/metrics.json"), `${JSON.stringify(reg2, null, 2)}\n`);
  const newCases = buildCases(kept.cases, cases);
  writeFileSync(P("mcp/golden/cases.jsonl"), casesText.replace(/\n?$/, "\n") + newCases.map((c) => JSON.stringify(c)).join("\n") + (newCases.length ? "\n" : ""));
  const total = cases.length + newCases.length;
  writeFileSync(P("mcp/golden/baseline.json"), `${JSON.stringify({ ...baseline, total })}\n`);
  const after = examScore();
  const restore = () => sh("git", ["checkout", "--", ...FILES]);
  if (after < before || after < baseline.score) {
    restore();
    summary(`mcp-self-improve: the exam score would drop (${before} -> ${after}). Nothing changed, no PR.`);
    return 0;
  }
  writeFileSync(P("mcp/golden/baseline.json"), `${JSON.stringify({ ...baseline, score: after, total })}\n`);
  try {
    sh("npx", ["tsc", "--noEmit", "-p", "."]);
    sh("npx", ["vitest", "run", "--config", "vitest.light.config.mts"]);
  } catch {
    restore();
    summary("mcp-self-improve: tsc or the light tests failed with the drafts. Nothing changed, no PR.");
    return 0;
  }

  const today = new Date().toISOString().slice(0, 10);
  const branch = branchName(today, env);
  const body = prBody({ tickets: tickets.length, noGuide: noGuide.length, since: since.slice(0, 10), model, before, after, oldTotal: cases.length, total, added, kept, newCases });
  const prToken = String(env.MCP_SELF_IMPROVE_PR_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN || "").trim();
  const ghEnv = minimalEnv(process.env, { GH_TOKEN: prToken, GH_REPO: env.GITHUB_REPOSITORY ?? "" });
  sh("git", ["checkout", "-b", branch]);
  sh("git", ["add", ...FILES]);
  sh("git", ["-c", "user.name=mcp-self-improve[bot]", "-c", "user.email=mcp-self-improve@users.noreply.github.com", "commit", "-m", `chore(mcp): self-improvement drafts ${today} (human review)\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`]);
  const auth = Buffer.from(`x-access-token:${prToken}`).toString("base64");
  sh("git", ["-c", `http.https://github.com/.extraheader=AUTHORIZATION: basic ${auth}`, "push", "-u", "origin", branch]);
  const create = (labels) => sh("gh", ["pr", "create", "--draft", "--base", "main", "--head", branch, "--title", `AI connector self-improvement drafts (${today}): human review`, "--body", body, ...labels.flatMap((l) => ["--label", l])], { env: ghEnv }).trim();
  let url;
  try {
    url = create(LABELS);
  } catch {
    // The labels may not exist yet and this job may not create labels (no issues: write); the PR still opens.
    url = create([]);
  }
  summary(`mcp-self-improve: opened ${url} (draft, for human review; not merged).`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.log(`mcp-self-improve: stopped (${e?.constructor?.name ?? "error"}). Nothing merged.`);
      process.exit(1);
    },
  );
}
