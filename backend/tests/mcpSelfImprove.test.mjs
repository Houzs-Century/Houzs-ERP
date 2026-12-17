import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  applyAliases,
  branchName,
  buildCases,
  DEFAULT_MODEL,
  extractNoGuide,
  extractTickets,
  zhKnown,
  main,
  minimalEnv,
  missingSecrets,
  modelOf,
  prBody,
  safeText,
  validateProposal,
  vocabulary,
} from "../scripts/mcp-self-improve.mjs";

const registry = JSON.parse(readFileSync(new URL("../mcp/metrics.json", import.meta.url), "utf8"));
const glossaryText = readFileSync(new URL("../src/services/mcp-howto-glossary.ts", import.meta.url), "utf8");
const vocab = vocabulary(registry, glossaryText, readFileSync(new URL("../src/services/mcp-metrics.ts", import.meta.url), "utf8"));
const ids = registry.metrics.map((m) => m.id);

test("not available yet: with a required secret missing it changes nothing and succeeds", async () => {
  expect(missingSecrets({})).toEqual(["ANTHROPIC_API_KEY", "IT_HUB_URL", "IT_HUB_API_KEY"]);
  expect(missingSecrets({ ANTHROPIC_API_KEY: "x", IT_HUB_URL: " ", IT_HUB_API_KEY: "y" })).toEqual(["IT_HUB_URL"]);
  const lines = [];
  const log = console.log;
  console.log = (l) => lines.push(String(l));
  try {
    expect(await main({ IT_HUB_URL: "https://hub.example.test" })).toBe(0);
  } finally {
    console.log = log;
  }
  expect(lines.join("\n")).toMatch(/not available yet, secret\(s\) not set: ANTHROPIC_API_KEY, IT_HUB_API_KEY/);
});

test("the model is claude-sonnet-5-5 unless MCP_SELF_IMPROVE_MODEL names another", () => {
  expect(DEFAULT_MODEL).toBe("claude-sonnet-5-5");
  expect(modelOf({})).toBe("claude-sonnet-5-5");
  expect(modelOf({ MCP_SELF_IMPROVE_MODEL: " claude-opus-5-5 " })).toBe("claude-opus-5-5");
});

test("tickets: this system's mcp_error reports only, never who reported them", () => {
  const body = { data: [
    { code: "IT-1", reporter: "ZZTEST Person", meta: { system: "HOUZS_ERP", question: "sales this month", metric_id: "erp.sales.amount_rm", mcp_value: "5000", staff_value: "5200", staff_id: 9, company: "HOUZS" } },
    { meta: { system: "HOOKKA_ERP", question: "other system" } },
    { meta: { question: "" } },
  ] };
  expect(extractTickets(body)).toEqual([{ question: "sales this month", metric_id: "erp.sales.amount_rm", ai_value: "5000", staff_value: "5200" }]);
  expect(JSON.stringify(extractTickets(body))).not.toMatch(/ZZTEST Person|staff_id|IT-1/);
  expect(extractNoGuide({ noGuide: [{ tool: "metric_definition", question: "customer lifetime value", times: 3 }, { question: "" }] })).toEqual([{ tool: "metric_definition", question: "customer lifetime value", times: 3 }]);
});

test("a question or alias carries registry / glossary words only: no names, figures, emails or links", () => {
  expect(safeText("How much did we sell this month?", vocab)).toBe(true);
  expect(safeText("sales for ZZTEST showroom this month", vocab)).toBe(true);
  expect(safeText("毛利率", vocab)).toBe(true);
  expect(safeText("How much did Tan Ah Kow sell?", vocab)).toBe(false);
  expect(safeText("sales over RM 5000", vocab)).toBe(false);
  expect(safeText("sales for someone@example.com", vocab)).toBe(false);
  expect(safeText("see https://x.test", vocab)).toBe(false);
  expect(safeText("ZZTEST", vocab)).toBe(false);
});

test("ZZTEST is a bare word only; names, Chinese names, @mentions, #numbers and markdown links are refused", () => {
  expect(safeText("sales for zztest this month", vocab)).toBe(true);
  expect(safeText("sales for ZZTEST-tan-ah-kow this month", vocab)).toBe(false);
  expect(safeText("sales for ZZTEST_tan this month", vocab)).toBe(false);
  expect(safeText("sales for ZZTESTName this month", vocab)).toBe(false);
  expect(safeText("陈大文 销售额", vocab)).toBe(false);
  expect(safeText("sales for @someone", vocab)).toBe(false);
  expect(safeText("sales for #12", vocab)).toBe(false);
  expect(safeText("[sales](x)", vocab)).toBe(false);
  expect(safeText("sales //", vocab)).toBe(false);
  expect(zhKnown("毛利率", vocab.zh)).toBe(true);
  expect(zhKnown("陈大文", vocab.zh)).toBe(false);
});

test("validateProposal keeps safe drafts and drops the rest, with reasons only; no glossary text is kept", () => {
  const kept = validateProposal(
    {
      cases: [
        { question: "How much did we sell this month?", expect: "metric", metric_id: "erp.sales.amount_rm" },
        { question: "What is our customer lifetime value?", expect: "not_defined", metric_id: null },
        { question: "sales for Wonderbed", expect: "metric", metric_id: "erp.sales.amount_rm" },
        { question: "sales this month", expect: "metric", metric_id: "erp.nope" },
        { question: "sales this month", expect: "erp_get", metric_id: null },
      ],
      aliases: [{ metric_id: "erp.sales.amount_rm", alias: "Sales Amount" }, { metric_id: "erp.nope", alias: "sales" }, { metric_id: "erp.sales.amount_rm", alias: "ZZTEST-wonderbed sales" }, { metric_id: "erp.sales.amount_rm", alias: "@team sales" }],
      glossary: [{ term: "anything", keywords: [], definition: "free text never reaches the repository" }],
    },
    { metricIds: new Set(ids), existingQuestions: new Set(["What is our customer lifetime value?"]), vocab },
  );
  expect(kept.cases).toEqual([{ question: "How much did we sell this month?", expect: "metric", metric_id: "erp.sales.amount_rm" }]);
  expect(kept.aliases).toEqual([{ metric_id: "erp.sales.amount_rm", alias: "sales amount" }]);
  expect(kept).not.toHaveProperty("glossary");
  expect(kept.dropped.length).toBe(7);
  expect(kept.dropped.join(" ")).not.toMatch(/Wonderbed|wonderbed|team/);
});

test("new cases number after the last erp-N, in the exam's own shape", () => {
  const made = buildCases(
    [{ question: "How much did we sell this month?", expect: "metric", metric_id: "erp.sales.amount_rm" }, { question: "What is our churn rate?", expect: "not_defined", metric_id: null }],
    [{ id: "erp-29" }, { id: "erp-190" }],
  );
  expect(made).toEqual([
    { id: "erp-191", principal: "admin", tool: "metric_definition", args: { question: "How much did we sell this month?" }, question: "How much did we sell this month?", expect: [{ path: "matched", equals: true }, { path: "metrics.0.id", equals: "erp.sales.amount_rm" }] },
    { id: "erp-192", principal: "admin", tool: "metric_definition", args: { question: "What is our churn rate?" }, question: "What is our churn rate?", expect: [{ path: "matched", equals: false }, { path: "answer", contains: "not defined in Houzs ERP" }], note: "no-guide" },
  ]);
});

test("aliases are added once, the registry is not mutated", () => {
  const id = ids[0];
  const r = applyAliases(registry, [{ metric_id: id, alias: "zz new alias" }, { metric_id: id, alias: "zz new alias" }, { metric_id: "erp.nope", alias: "x" }]);
  expect(r.added).toBe(1);
  expect(r.registry.metrics[0].aliases).toContain("zz new alias");
  expect(registry.metrics[0].aliases ?? []).not.toContain("zz new alias");
});

test("child processes get no secret; the branch is unique per run; the PR body is for human review", () => {
  const env = minimalEnv({ PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "k", IT_HUB_API_KEY: "h", HOUZS_QUESTION_LOG_TOKEN: "t", MCP_SELF_IMPROVE_PR_TOKEN: "p", GH_TOKEN: "g" });
  expect(env).toEqual({ PATH: "/bin", HOME: "/h", HUSKY: "0" });
  expect(branchName("2026-12-17", { GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "2" })).toBe("auto/mcp-self-improve-2026-12-17-123-2");
  const body = prBody({ tickets: 2, noGuide: 0, since: "2026-12-10", model: "claude-sonnet-5-5", before: 190, after: 191, oldTotal: 190, total: 192, added: 1, kept: { aliases: [{ metric_id: "erp.sales.amount_rm", alias: "sales amount" }] }, newCases: buildCases([{ question: "sales this month", expect: "metric", metric_id: "erp.sales.amount_rm" }, { question: "churn rate", expect: "not_defined", metric_id: null }], [{ id: "erp-190" }]) });
  expect(body).toMatch(/Never auto-merge/);
  expect(body).not.toMatch(/[Gg]lossary/);
  expect(body).toMatch(/1 new case\(s\) fail today/);
  expect(body).toMatch(/erp-192: "churn rate" \(not defined\)/);
  expect(body.trim().endsWith("🤖 Generated with [Claude Code](https://claude.com/claude-code)")).toBe(true);
});

test("the workflow: weekly + manual, PR-only permissions, secrets reach the script step only", () => {
  const wf = readFileSync(new URL("../../.github/workflows/mcp-self-improve.yml", import.meta.url), "utf8");
  expect(wf).toMatch(/permissions:\n {2}contents: write\n {2}pull-requests: write\n\n/);
  expect(wf).not.toMatch(/issues: write|id-token|SUPABASE_SERVICE_ROLE_KEY|DATABASE_URL/);
  expect(wf).toMatch(/persist-credentials: false/);
  expect(wf).toMatch(/npm ci --ignore-scripts/);
  expect(wf).toMatch(/node scripts\/mcp-self-improve\.mjs/);
});
