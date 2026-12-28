type Obj = Record<string, unknown>;
type Prop = { type?: unknown; enum?: unknown; description?: unknown };
type Schema = { properties?: Record<string, unknown>; additionalProperties?: unknown };

/** The arguments ready to use, or one sentence naming what cannot be read. A value the person sent is never repeated in it. */
export type ArgsRead = { ok: true; args: Obj } | { ok: false; message: string };

const OLDER_NAMES: Record<string, Record<string, string>> = { search: { q: "query" } };
const COMPANIES = ["HOUZS", "2990"];
const DAY_ARGS = new Set(["since", "from", "to", "date"]);

const realDay = (v: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

const parsed = (t: string): unknown => {
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
};

const quoted = (names: readonly string[]): string => names.map((n) => `"${n}"`).join(", ");

function readOne(name: string, value: unknown, p: Prop): { value: unknown } | { why: string } {
  if (value === null || value === undefined) return { value };
  let v = value;
  if (p.type === "string") {
    if (typeof v === "number" && Number.isFinite(v)) v = String(v);
    if (typeof v !== "string") return { why: `"${name}" must be text` };
  } else if (p.type === "number" || p.type === "integer") {
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) v = Number(v);
    if (typeof v !== "number" || !Number.isFinite(v)) return { why: `"${name}" must be a number` };
  } else if (p.type === "boolean") {
    if (v === "true" || v === "false") v = v === "true";
    if (typeof v !== "boolean") return { why: `"${name}" must be true or false` };
  } else if (p.type === "object" || p.type === "array") {
    const list: unknown = typeof v === "string" ? parsed(v) : v;
    const fits = p.type === "array" ? Array.isArray(list) : typeof list === "object" && list !== null && !Array.isArray(list);
    return fits ? { value: list } : { why: `"${name}" must be ${p.type === "array" ? "a list" : "an object of named values"}` };
  }
  if (typeof v !== "string" || !v.trim()) return { value: v };
  const text = v.trim();
  if (Array.isArray(p.enum)) {
    const options = p.enum.filter((x): x is string => typeof x === "string");
    const hit = options.find((x) => x.toLowerCase() === text.toLowerCase());
    return hit === undefined ? { why: `"${name}" takes one of: ${options.join(", ")}` } : { value: hit };
  }
  if (DAY_ARGS.has(name) && /^YYYY-MM-DD/.test(String(p.description ?? "")) && !realDay(text)) return { why: `"${name}" must be a real date as YYYY-MM-DD` };
  return { value: v };
}

/**
 * A tool's arguments checked against its own inputSchema before it runs. A misspelled filter ("month" for "period")
 * is refused, because dropping it answers a different question as if it were the one asked. `company` is always known:
 * a tool without it works on no company or on the company its confirmation already holds.
 */
export function readToolArgs(tool: { name: string; inputSchema: unknown }, raw: unknown): ArgsRead {
  if (raw !== null && raw !== undefined && (typeof raw !== "object" || Array.isArray(raw))) return { ok: false, message: "Nothing was looked up or changed: the arguments must be an object of named values." };
  const schema = (tool.inputSchema ?? {}) as Schema;
  const props = (schema.properties ?? {}) as Record<string, Prop>;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(props, k);
  const alias = OLDER_NAMES[tool.name] ?? {};
  const args: Obj = {};
  const unknown: string[] = [];
  const wrong: string[] = [];
  for (const [given, value] of Object.entries((raw ?? {}) as Obj)) {
    const k = !has(given) && Object.prototype.hasOwnProperty.call(alias, given) ? alias[given] : given;
    if (k === "company") {
      const code = typeof value === "number" ? String(value) : value;
      if (code === null || code === undefined || code === "") continue;
      const hit = typeof code === "string" ? COMPANIES.find((x) => x.toLowerCase() === code.trim().toLowerCase()) : undefined;
      if (hit) args.company = hit;
      else wrong.push(`"company" takes one of: ${COMPANIES.join(", ")}`);
    } else if (!has(k)) {
      if (schema.additionalProperties === false) unknown.push(given.replace(/[^\w.-]/g, "").slice(0, 40) || "(unnamed)");
      else args[k] = value;
    } else {
      const r = readOne(k, value, props[k]);
      if ("why" in r) wrong.push(r.why);
      else if (args[k] === undefined || args[k] === null || (k === given && r.value !== null)) args[k] = r.value;
    }
  }
  if (!unknown.length && !wrong.length) return { ok: true, args };
  const names = Object.keys(props);
  const said = [
    ...(unknown.length ? [`${tool.name} has no ${quoted(unknown.slice(0, 5))}. ${names.length ? `It takes: ${names.join(", ")}.` : "It takes nothing."}`] : []),
    ...wrong.map((w) => `${w}.`),
  ];
  return { ok: false, message: `Nothing was looked up or changed: ${said.join(" ")} Correct it and call again.` };
}
