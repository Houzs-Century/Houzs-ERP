import { readdirSync, readFileSync } from "node:fs";
import postgres from "postgres";
import { summarise, toolNamesIn, vocabularyOf } from "./lib/mcp-question-log.mjs";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL not set. Aborting.");
  process.exit(1);
}
const bank = readFileSync(new URL("../mcp/golden/questions.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean).flatMap((l) => Object.values(JSON.parse(l).ask));
const services = new URL("../src/services/", import.meta.url);
const tools = toolNamesIn(readdirSync(services).filter((f) => /^mcp-.*(?<!\.test)\.ts$/.test(f)).map((f) => new URL(f, services)).concat(new URL("../src/routes/mcp.ts", import.meta.url)).map((u) => readFileSync(u, "utf8")));
const pg = postgres(url, { ssl: "require", prepare: false, max: 1, connection: { default_transaction_read_only: "on" } });
try {
  const [all] = await pg`SELECT count(*)::int AS calls, count(DISTINCT user_id)::int AS people FROM public.mcp_calls WHERE created_at > now() - interval '90 days'`;
  const rows = await pg`SELECT tool, user_id, error_class, question_redacted AS q FROM public.mcp_calls WHERE question_redacted IS NOT NULL AND created_at > now() - interval '90 days' LIMIT 50000`;
  console.log(JSON.stringify({ days: 90, ...all, ...summarise(rows, vocabularyOf(bank), 3, tools) }, null, 1));
} finally {
  await pg.end();
}
