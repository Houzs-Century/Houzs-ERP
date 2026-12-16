import { HIDDEN_MONEY, PAY_KEY, PRICE_RULE_KEY, PRODUCT_COST_KEY } from "./mcp-access";

export { HIDDEN_MONEY };
export const HIDDEN_MONEY_NOTE = `Amounts you have no access to show as "${HIDDEN_MONEY}" and are left out of every total.`;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

export type MoneyFamily = "cost" | "pay" | "priceRules";

const FAMILY_KEY: Record<MoneyFamily, RegExp> = {
  pay: PAY_KEY,
  priceRules: PRICE_RULE_KEY,
  cost: /(cost|cogs|margin|markup|profit|gross_?pct|gp_?pct|^total_?value_?(sen|rm)$)/i,
};

/** Whether a read value is a money field masked for this person. */
export const isHiddenMoney = (v: unknown): boolean => v === HIDDEN_MONEY;

/** Collect the keys whose value redactMoney masked (any depth). */
export function maskedKeysIn(v: unknown, into: Set<string>, depth = 0): Set<string> {
  if (depth > 40 || !v || typeof v !== "object") return into;
  if (Array.isArray(v)) {
    for (const x of v) maskedKeysIn(x, into, depth + 1);
    return into;
  }
  for (const [k, val] of Object.entries(v)) {
    if (val === HIDDEN_MONEY) into.add(k);
    else maskedKeysIn(val, into, depth + 1);
  }
  return into;
}

/** The money families behind the keys redactMoney masked (credential keys name no family). */
export function hiddenFamilies(maskedKeys: Iterable<string>): MoneyFamily[] {
  const out = new Set<MoneyFamily>();
  for (const k of maskedKeys) {
    const f = (["pay", "priceRules", "cost"] as const).find((x) => FAMILY_KEY[x].test(k)) ?? (PRODUCT_COST_KEY.test(k) ? "cost" : undefined);
    if (f) out.add(f);
  }
  return [...out];
}

const NOT_MONEY = /(qty|quantity|quantities|units|pcs|count|sets|lines|orders|days|minutes|workers|number|id|code|date|at|name|note|notes|status|period|from|to|skus|products|items)$/i;
const NOT_MONEY_PREFIX = /^(no|missing|without)[A-Z_]/;
const COUNT_KEY = /^(products|items|skus|lines|rows|count|n|qty|quantity|customers|suppliers|orders)$/i;
const NUMBERISH = /^-?[\d,.]+$/;

/** A quick answer with every field of a hidden money family printing HIDDEN_MONEY (never 0, never a partial total); masked = whether anything was. */
export function maskHiddenMoney(summary: Obj, families: readonly MoneyFamily[]): { value: Obj; masked: boolean } {
  const tests = families.map((f) => FAMILY_KEY[f]);
  if (!tests.length) return { value: summary, masked: false };
  const seen = { masked: false };
  const isMoney = (k: string) => !NOT_MONEY.test(k) && !NOT_MONEY_PREFIX.test(k) && tests.some((t) => t.test(k));
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > 40) return v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (!isObj(v)) return v;
    const out: Obj = {};
    let moneyHere = false;
    for (const [k, val] of Object.entries(v)) {
      const onlyCounts = isObj(val) && Object.keys(val).length > 0 && Object.entries(val).every(([kk, vv]) => COUNT_KEY.test(kk) && (typeof vv === "number" || vv === null));
      const shaped = typeof val === "number" || isObj(val) || Array.isArray(val) || (typeof val === "string" && NUMBERISH.test(val));
      if (isMoney(k) && !onlyCounts && val !== null && val !== undefined && val !== HIDDEN_MONEY && shaped) {
        out[k] = HIDDEN_MONEY;
        seen.masked = moneyHere = true;
      } else {
        if (val === HIDDEN_MONEY) seen.masked = true;
        out[k] = walk(val, depth + 1);
      }
    }
    if (moneyHere) for (const k of Object.keys(out)) if (/(change|growth)pct$/i.test(k) && out[k] !== null && out[k] !== undefined) out[k] = HIDDEN_MONEY;
    return out;
  };
  const value = walk(summary, 0) as Obj;
  return { value: seen.masked ? { ...value, moneyNote: HIDDEN_MONEY_NOTE } : value, masked: seen.masked };
}

/** Wrap a quick answer's reads: note the keys redactMoney masked, then mask the matching money in the answer built from them (sales_summary, delivery_summary). */
export function maskingReads<R extends { ok: boolean; value?: unknown }, Q>(read: (path: string, query: Q) => Promise<R>): { read: (path: string, query: Q) => Promise<R>; mask: (body: unknown) => unknown } {
  const masked = new Set<string>();
  return {
    read: async (path, query) => {
      const r = await read(path, query);
      if (r.ok) maskedKeysIn(r.value, masked);
      return r;
    },
    mask: (body) => {
      const families = hiddenFamilies(masked);
      return families.length && isObj(body) ? maskHiddenMoney(body, families).value : body;
    },
  };
}
