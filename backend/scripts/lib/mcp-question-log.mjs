/** Which languages a question is written in: zh, ms, en or mix. */
export function languageOf(text) {
  const zh = /[㐀-鿿]/.test(text);
  const latin = (text.toLowerCase().match(/[a-z]{2,}/g) ?? []).filter((w) => !/^(so|do|po|grn|hc|pdf|erp)$/.test(w));
  if (zh) return latin.length ? "mix" : "zh";
  return latin.some((w) => MALAY.has(w)) ? "ms" : "en";
}

const MALAY = new Set("apa berapa mana macam nak buat yang tak ada saya kita dah belum bulan hari ini ni tukar hantar jualan stok pelanggan pembekal kenapa siapa bagi tunjuk tambah letak sahkan untuk dalam dan pada kes kelindan tarikh jadi batal kena boleh semua sampai barang gudang sambung dengan tolong".split(" "));

const pairsOf = (run) => Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2));
const wordsOf = (text) => new Set([...(text.toLowerCase().match(/[a-z]{3,}/g) ?? []), ...(text.match(/[㐀-鿿]{2,}/g) ?? []).flatMap(pairsOf)]);

/** Counts only, for a public log: no question, name or number is returned. A word is named only when it is in our own guides and several people used it. */
export function summarise(rows, vocabulary, minPeople, tools) {
  const count = (key) => Object.fromEntries([...rows.reduce((m, r) => m.set(key(r), (m.get(key(r)) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]));
  const people = new Map();
  for (const r of rows) for (const w of wordsOf(r.q)) if (vocabulary.has(w)) people.set(w, (people.get(w) ?? new Set()).add(r.user_id));
  const shared = [...people].filter(([, who]) => who.size >= minPeople).sort((a, b) => b[1].size - a[1].size);
  return {
    questions: rows.length,
    people: new Set(rows.map((r) => r.user_id)).size,
    byTool: count((r) => (tools.has(r.tool) ? r.tool : "other")),
    byLanguage: count((r) => languageOf(r.q)),
    noGuideByLanguage: Object.fromEntries(Object.entries(rows.filter((r) => r.error_class === "no_guide").reduce((m, r) => ({ ...m, [languageOf(r.q)]: (m[languageOf(r.q)] ?? 0) + 1 }), {}))),
    outcomes: count((r) => r.error_class ?? "answered"),
    sharedWords: Object.fromEntries(shared.slice(0, 80).map(([w, who]) => [w, who.size])),
  };
}

/** The words of our own bank and guides, the only ones the log may name. */
export const vocabularyOf = (texts) => new Set(texts.flatMap((t) => [...wordsOf(t)]));

/** The tool names our own source declares; any other name in the log is counted as "other". */
export const toolNamesIn = (sources) => new Set(sources.flatMap((s) => [...s.matchAll(/\bname: "([a-z][a-z0-9_]+)"/g)].map((m) => m[1])));
