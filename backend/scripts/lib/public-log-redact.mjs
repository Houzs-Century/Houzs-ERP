// Pure redaction rules for public-log-guard.mjs (which installs them on the
// process streams). Kept apart so a checker can import the rules without
// patching its own output.

const HIDDEN = "[hidden]";

const MONEY_PARTS = new Set(["sen", "rm", "myr", "cost", "costs", "price", "prices", "amount", "amounts", "cogs", "revenue", "balance", "subtotal"]);
const COUNT_PARTS = new Set(["count", "counts", "qty", "rows", "lines", "lots", "items", "skus", "docs", "n", "num", "ids", "id", "code", "codes", "key", "keys", "missing", "zero"]);

// Word parts of an identifier: unit_cost_sen, unitCostSen and UNIT_COST_SEN
// all read as [unit, cost, sen].
function parts(key) {
  return String(key).split(/_+|(?<=[a-z0-9])(?=[A-Z])/).map((p) => p.toLowerCase()).filter(Boolean);
}

// A key ending in a money unit is money whatever counts it names first:
// `lines_sen` (a sum of line costs) once read as a count because of "lines",
// and order costs went out unredacted (repair-sofa-combo-set-cost, 2026-11-18).
const UNIT_PARTS = new Set(["sen", "rm", "myr"]);

export function isMoneyKey(key) {
  const p = parts(key);
  if (UNIT_PARTS.has(p[p.length - 1])) return true;
  return p.some((x) => MONEY_PARTS.has(x)) && !p.some((x) => COUNT_PARTS.has(x));
}

const NUM = String.raw`-?\d(?:[\d,]*\d)?(?:\.\d+)?`;
const RULES = [
  [new RegExp(String.raw`\b(RM|MYR)(\s?)${NUM}`, "g"), (_m, cur, sp) => `${cur}${sp}${HIDDEN}`],
  [new RegExp(String.raw`(^|[^\w.])${NUM}(\s?)(sen|RM|MYR)\b`, "g"), (_m, pre, sp, unit) => `${pre}${HIDDEN}${sp}${unit}`],
  [
    new RegExp(String.raw`\b([A-Za-z_][A-Za-z0-9_]*)("?\s*[=:]\s*"?|[ \t]+)${NUM}`, "g"),
    (m, key, sep) => (isMoneyKey(key) ? `${key}${sep}${HIDDEN}` : m),
  ],
  [/(^|[^\w.:-])-?\d(?:[\d,]*\d)?\.\d{2}(?![\d%.\w])/g, (_m, pre) => `${pre}${HIDDEN}`],
  // Which document and whose contact details are not public either; the document kind stays readable.
  [/\b((?:[A-Z0-9]{2,6}-)?(?:SO|PO|GR|GRN|DO|DR|I|SI|PI|INV|CN|DN|PR|PV|OR|RV|RC|JV|ST|CSO|CDO|CR|ASSR)-)(?:\d{4}-)?\d{3,6}(?!\d)/g, (_m, kind) => `${kind}${HIDDEN}`],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/g, () => HIDDEN],
  [/(^|[^\w.-])(?:\+?60|0)1\d[- ]?\d{3,4}[- ]?\d{3,4}(?!\d)/g, (_m, pre) => `${pre}${HIDDEN}`],
];

export function redactMoney(text) {
  let out = String(text);
  for (const [re, fn] of RULES) out = out.replace(re, fn);
  return out;
}

export function redactRow(value, depth = 0) {
  if (depth > 6 || value == null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redactRow(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = isMoneyKey(k) && v != null && typeof v !== "object" ? HIDDEN : redactRow(v, depth + 1);
  }
  return out;
}

// A guard whose patterns match nothing reports every log as clean. Refuse to
// run rather than run unguarded.
const PROBES = [
  ["RM12.34", "RM[hidden]"],
  ["@ RM1,250.00/u", "@ RM[hidden]/u"],
  ["seed lot 7 (3 @ 12345 sen)", "seed lot 7 (3 @ [hidden] sen)"],
  ["unit_cost_sen=4500 consumed=3", "unit_cost_sen=[hidden] consumed=3"],
  ['{"total_cost_sen":900,"qty":2}', '{"total_cost_sen":[hidden],"qty":2}'],
  ["total=12.50", "total=[hidden]"],
  ["qty 3  price 4500  total 9000", "qty 3  price [hidden]  total 9000"],
  ["cost 12.5 RM", "cost [hidden] RM"],
  ["discount_sen 300 cost_count 4", "discount_sen [hidden] cost_count 4"],
  ["vs lines_sen=900; sofa_lines_sen=900; lines=3", "vs lines_sen=[hidden]; sofa_lines_sen=[hidden]; lines=3"],
  ["HC-SO-004773 -> 2990-PO-2610-007, SO-010183", "HC-SO-[hidden] -> 2990-PO-[hidden], SO-[hidden]"],
  ["by someone@example.test, +60123456789 / 012-345 6789", "by [hidden], [hidden] / [hidden]"],
  ["migration 20261226T0600_own.sql, vitest@4.1.10, item HC-BED-1020", "migration 20261226T0600_own.sql, vitest@4.1.10, item HC-BED-1020"],
  ["lots=12 qty=3 costless_count=4 2026-11-10T12:00:00.000Z 12.5%", "lots=12 qty=3 costless_count=4 2026-11-10T12:00:00.000Z 12.5%"],
];
export function selfTest() {
  for (const [input, want] of PROBES) {
    const got = redactMoney(input);
    if (got !== want) throw new Error(`public-log-guard self-test failed: ${JSON.stringify(input)} -> ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  }
}
