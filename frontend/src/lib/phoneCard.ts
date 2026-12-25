import type { ReactNode } from "react";

/** What a list row shows on a phone, picked from the list's own columns. */
export type PhoneCard<C> = {
  lead: C | undefined;
  title: C | undefined;
  sub: C | undefined;
  state: C | undefined;
  facts: C[];
  actions: C[];
  rest: C[];
};

export type PhoneCardChoice = { primary?: string; sub?: string; state?: string; cells?: readonly string[]; lead?: string };

type CardColumn = { key: string; label: string };

const MOST_FACTS = 4;
const MOST_LOOKED_AT_FOR_A_NAME = 4;

const words = (c: CardColumn): string =>
  ` ${c.key.replace(/([a-z])([A-Z])/g, "$1 $2")} | ${c.label} `.toLowerCase().replace(/[_.:/-]/g, " ").replace(/\s+/g, " ");
const says = (rule: RegExp) => (c: CardColumn): boolean => rule.test(words(c));
const isCalled = (rule: RegExp) => (c: CardColumn): boolean => rule.test(c.label.trim().toLowerCase());

const isTick = (c: CardColumn): boolean => /select|check(box)?$|^tick$/i.test(c.key) && !c.label.trim();
const isAction = (c: CardColumn): boolean =>
  isCalled(/^actions$/)(c) || (!c.label.trim() && /^(action|acts?|menu|undo|edit|go|x|remove|open|button|\w+_actions?|actions)$/i.test(c.key));

const isMoment = isCalled(/^(date|when|time|done|month|period|bill month|from month|last change|in stage since|(checked|paid|received|consumed|closed) (at|on)|.* (date|on))$/);
const isPeriod = isCalled(/^(month|period|bill month)$/);
const isSort = isCalled(/^(#|kind|type|category|mark|assigned free|status|stage)$/);
const isNumbered = isCalled(/^(no\.?|number|doc(ument)? no\.?|.* no\.?)$/);
const isNamed = says(/\b(customer|debtor|supplier|creditor|party|payee|pay to|bill to|name|member|employee|lorry|product|item|model|description|title|project|fair|event|order|merchant|acquirer|problem|who|what)\b/);
const isPerson = says(/\b(name|title|description|project|supplier|customer|debtor|payee|pay to|bill to|party|employee|member|problem|event|requested by)\b/);
const isCode = says(/\b(code|emp no|employee id)\b/);
const isAside = says(/\b(phone|email|address|by \||type|category|status|date|dates|account no|code|3pl|sku|amount|total|sales)\b/);
const isAmountLike = says(/\b(goods|rate|price|disc|value|cost|qty|quantity|units|lines|days|hours|payments|entries)\b/);

const STATE = [says(/\b(status|stage)\b/), says(/\b(verdict|result|assigned free|where it is)\b/)];
const WHEN = [
  says(/\b(due|deliver before|deliver by|delivery date|expected|expires|eta|pay by|next service)\b/),
  says(/\b(delivered|date|dates|when|period|paid on|received at|received \||posted|submitted|checked at|start|month|done \|)\b/),
];
const MONEY = [
  says(/\b(outstanding|still owed|owed|left|unpaid)\b/),
  says(/\b(total|amount|net|commission|release|refund|billed|value|labor cost|closing stock|debit|balance)\b|\(rm\)/),
  says(/\b(cost|sales)\b/),
];
const HOW_LATE = says(/\b(overdue|age|days|waiting)\b/);
const LONG = says(/\b(notes?|remarks?|reason|message|why|address|what is wrong|photos?|barcode)\b|#/);

const firstOf = <C extends CardColumn>(columns: readonly C[], rules: readonly ((c: C) => boolean)[]): C | undefined => {
  for (const rule of rules) {
    const hit = columns.find(rule);
    if (hit) return hit;
  }
  return undefined;
};

function titleOf<C extends CardColumn>(shown: readonly C[]): { title: C | undefined; code: C | undefined } {
  const first = shown[0];
  if (!first) return { title: undefined, code: undefined };
  const near = shown.slice(0, MOST_LOOKED_AT_FOR_A_NAME);
  const isName = (c: C) => c !== first && isNamed(c) && !isAside(c) && !isAmountLike(c) && !isMoment(c);
  if (isMoment(first) || isSort(first)) {
    const other = near.find((c) => c !== first && isNumbered(c) && !isPeriod(first)) ?? near.find(isName);
    if (other) return titleBesideCode(other, near);
    return { title: first, code: undefined };
  }
  return titleBesideCode(first, near);
}

function titleBesideCode<C extends CardColumn>(guess: C, near: readonly C[]): { title: C; code: C | undefined } {
  if (!isCode(guess)) return { title: guess, code: undefined };
  const name = near.find((c) => c !== guess && isPerson(c) && !isAside(c));
  return name ? { title: name, code: guess } : { title: guess, code: undefined };
}

/**
 * One row of any list on a phone: its name, who it is about, its state, the
 * date and the amount that matter. What is left stays one press away. `chosen`
 * overrules the guess for a list whose readers look for something else.
 */
export function phoneCardOf<C extends CardColumn>(columns: readonly C[], chosen: PhoneCardChoice | null, spare: readonly C[]): PhoneCard<C> {
  const byKey = (key: string | undefined): C | undefined =>
    key === undefined ? undefined : columns.find((c) => c.key === key) ?? spare.find((c) => c.key === key);
  const lead = byKey(chosen?.lead) ?? columns.find(isTick);
  const actions = columns.filter((c) => c !== lead && isAction(c));
  const shown = columns.filter((c) => c !== lead && !actions.includes(c) && c.label.trim() !== "");

  const guess = titleOf(shown);
  const title = byKey(chosen?.primary) ?? guess.title;
  const left = shown.filter((c) => c !== title);
  const state = byKey(chosen?.state) ?? firstOf(left, STATE);
  const isFree = (c: C) => c !== title && c !== state;
  const sub = byKey(chosen?.sub)
    ?? (guess.code && guess.code !== title ? guess.code : left.find((c) => isFree(c) && isPerson(c) && !isAside(c) && !isMoment(c)));

  let facts: C[];
  if (chosen?.cells) {
    facts = chosen.cells.flatMap((key) => byKey(key) ?? []).filter((c) => isFree(c) && c !== sub && c !== lead && !actions.includes(c));
  } else {
    const open = left.filter((c) => isFree(c) && c !== sub);
    const room = MOST_FACTS - (state ? 1 : 0) - (sub ? 1 : 0);
    const when = firstOf(open, WHEN);
    const money = firstOf(open.filter((c) => c !== when), MONEY);
    const late = open.find((c) => c !== when && c !== money && HOW_LATE(c));
    const first = [when, money, late].filter((c): c is C => c !== undefined).slice(0, Math.max(2, room));
    const more = open.filter((c) => !first.includes(c) && !LONG(c)).slice(0, Math.max(0, room - first.length));
    const keep = new Set([...first, ...more]);
    const over = open.filter((c) => !keep.has(c));
    if (over.length === 1) keep.add(over[0]!);
    facts = open.filter((c) => keep.has(c));
  }
  const used = new Set<C | undefined>([lead, title, state, sub, ...facts, ...actions]);
  return { lead, title, sub, state, facts, actions, rest: columns.filter((c) => !used.has(c)) };
}

/** True for a cell with nothing to read in it: empty, a dash, or parts that all are. */
export function isBlankCell(node: ReactNode): boolean {
  if (node === null || node === undefined || typeof node === "boolean") return true;
  if (typeof node === "string") return /^[\s\-–—]*$/.test(node);
  if (typeof node === "number" || typeof node === "bigint") return false;
  if (Array.isArray(node)) return node.every((part) => isBlankCell(part as ReactNode));
  if (typeof node === "object" && "props" in node && typeof node.type === "string") {
    if (/^(img|svg|input|button|a|select|canvas|video)$/.test(node.type)) return false;
    return isBlankCell((node.props as { children?: ReactNode }).children);
  }
  return false;
}
