import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { languageOf, summarise, vocabularyOf } from "../scripts/lib/mcp-question-log.mjs";

const row = (user_id: number, q: string, error_class: string | null = null) => ({ tool: "search", user_id, error_class, q });

const TOOLS = new Set(["search"]);

describe("the question log report goes to a public log, so it holds counts only", () => {
  it("never names a word that is not in our own guides, nor one that few people used", () => {
    const out = summarise([row(1, "ZZTESTNAME order late"), row(2, "ZZTESTNAME order late"), row(3, "ZZTESTNAME order"), row(3, "late again")], vocabularyOf(["order late"]), 3, TOOLS);
    expect(out.sharedWords).toEqual({ order: 3, late: 3 });
    expect(JSON.stringify(out)).not.toContain("zztestname");
    expect(summarise([row(1, "order"), row(1, "order"), row(2, "order")], vocabularyOf(["order"]), 3, TOOLS).sharedWords).toEqual({});
  });

  it("tells the languages apart", () => {
    expect(["这个月卖多少", "这个月 sales 多少", "bulan ni jualan berapa", "sales this month", "SO 在哪里"].map(languageOf)).toEqual(["zh", "mix", "ms", "en", "zh"]);
  });

  it("reads every Malay and English question of our own bank as what it is", () => {
    const bank = readFileSync(resolve(__dirname, "../mcp/golden/questions.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { ask: { ms: string; en: string } });
    expect(bank.filter((q) => languageOf(q.ask.ms) !== "ms").map((q) => q.ask.ms)).toEqual([]);
    expect(bank.filter((q) => languageOf(q.ask.en) !== "en").map((q) => q.ask.en)).toEqual([]);
  });

  it("finds a Chinese word wherever it stands in the sentence, and names no tool that is not ours", () => {
    const out = summarise([row(1, "看订单"), row(2, "这订单"), { ...row(3, "订单"), tool: "ZZTEST-NAME" }], vocabularyOf(["订单"]), 3, TOOLS);
    expect(out.sharedWords).toEqual({ 订单: 3 });
    expect(out.byTool).toEqual({ search: 2, other: 1 });
  });

  it("counts what found no guide", () => {
    expect(summarise([row(1, "怎么请假", "no_guide"), row(2, "sales")], new Set(), 3, TOOLS)).toMatchObject({ questions: 2, people: 2, noGuideByLanguage: { zh: 1 }, outcomes: { no_guide: 1, answered: 1 } });
  });
});
