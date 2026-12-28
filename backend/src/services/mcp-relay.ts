import { fillRelay, matchRoute, RELAY_RE, RELAY_STANDIN, relayToken, type CatalogRoute } from "./mcp-route-catalog";

type Obj = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * One step of a job may hang on the record an earlier step opens: `/api/assr/{step1}/notes`. The record has no
 * id until that earlier step runs, so the token stays in the stored path and the id is put in at Approve time
 * from what the ERP answered. The card never shows a guessed number (owner 2026-12-24).
 */
export type RelayRead = { step: number } | { why: string } | null;

/**
 * Which earlier step this path leans on: `null` for an ordinary step, `{ step }` for one that hangs on step N,
 * or `{ why }` when the token itself is wrong. `at` is this step's own 1-based number.
 */
export function relayOf(path: string, at: number): RelayRead {
  const segs = path.split("/");
  const tokens = segs.filter((s) => s.includes("{") || s.includes("}"));
  if (!tokens.length) return null;
  if (tokens.length > 1) return { why: "a step may hang on only one earlier step, so its path holds one {stepN} at most." };
  const m = RELAY_RE.exec(tokens[0]);
  if (!m) return { why: `${tokens[0]} is not a step reference. Write a whole path segment as {step1}, {step2} and so on.` };
  const step = Number(m[1]);
  if (step >= at) return { why: `{step${step}} is this step or a later one. A step can only hang on a step before it.` };
  return { step };
}

/**
 * Which path parameter the step reference stands in for, by matching the stand-in path: that parameter's NAME is
 * what the created record must call its own id, so nothing is guessed from the shape of the answer.
 */
export function relayParam(method: string, path: string, step: number): string | null {
  const hit = matchRoute(method, fillRelay(path, step, RELAY_STANDIN));
  if (!hit) return null;
  const named = Object.entries(hit.params).filter(([, v]) => v === RELAY_STANDIN);
  return named.length === 1 ? named[0][0] : null;
}

const keysFor = (param: string): string[] => [...new Set([param, param.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), param.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())])];

/**
 * The id the earlier step's record was given, read from what the ERP answered, under the path parameter's own
 * name (`:docNo` -> `docNo` or `doc_no`). Nothing else is accepted: an answer that does not name the record
 * stops the job rather than letting a guessed id reach a write.
 */
export function createdId(param: string, created: unknown): { id: string } | { why: string } {
  const body = created && typeof created === "object" && !Array.isArray(created) ? (created as Obj) : {};
  const here = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? (body.data as Obj) : body;
  for (const k of keysFor(param)) {
    const v = here[k] ?? body[k];
    const id = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.trim() : "";
    /* The stand-in is the one value that must never be taken for a real id: a card promises it never reaches the
       ERP, and an answer of 0 would make that promise false (owner 2026-12-24). */
    if (id && id !== RELAY_STANDIN) return { id };
    if (id === RELAY_STANDIN) return { why: `the ERP answered ${param} ${RELAY_STANDIN}, which is the stand-in the AI uses and never a record` };
  }
  return { why: `the ERP did not say which record it opened (no ${param} in its answer)` };
}

/**
 * Is the id the ERP gave safe to put into this step's path? It must be a plain id, and the filled path must still
 * hit the very route this step was checked and priced against at propose time, never another one.
 */
export function relayFillRefusal(payload: Obj, step: number, id: string): string | null {
  /* A plain id, spelled out: letters, digits, dash and underscore only. The earlier list of forbidden characters
     let a brace, a colon and a space through, so `{step1}` itself could be sent to the ERP as a path
     (owner 2026-12-24: the card says a plain id, so the check must mean it). */
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return `the record it opened is called "${id}", which is not a plain id`;
  const filled = fillRelay(str(payload.path), step, id);
  const hit = matchRoute(str(payload.method), filled);
  if (!hit) return `${filled} is not the route this step was checked against`;
  if (`${hit.route.method} ${hit.route.path}` !== str(payload.routeKey)) return `${filled} now hits ${hit.route.method} ${hit.route.path}, not the ${str(payload.routeKey)} this step was checked and risk-rated against`;
  return null;
}

/** The step number this stored step hangs on, or 0. */
export const relayStepOf = (p: Obj): number => {
  const r = p.relay && typeof p.relay === "object" ? (p.relay as Obj) : {};
  const n = typeof r.step === "number" ? r.step : 0;
  return Number.isInteger(n) && n > 0 ? n : 0;
};

/** What the card says about a step that has no record number yet, in place of a number nobody can know. */
export const relayLine = (step: number): string =>
  `It hangs on the record step ${step} opens, which does not exist yet, so there is no number to show you here. The ERP gives it one when you click Approve, and this step uses that one. No number on this card is guessed.`;

/**
 * Why this step may not hang on a record an earlier step opens. `beforePath` is the read path as it will be
 * STORED, with the step reference still in it, because the card promises the ERP reads THAT record at Approve:
 * a read path that does not carry the reference reads a list or a parent instead, which does not check the new
 * record is the person's to change, so the promise would be unearned and the step is refused (owner 2026-12-24).
 */
export function relayRouteRefusal(route: CatalogRoute, beforePath: string | null, step: number): string | null {
  if (route.method === "DELETE") return "taking something away is never part of a job card.";
  if (route.current) return "this route is one the AI reads by its fields, so it cannot hang on a record that does not exist yet.";
  if (route.replacesRows || route.review || route.keepMapKeys || route.keepAsBefore || route.listKeys) return "this route needs the record read before it to know what it keeps, and a record that does not exist yet cannot be read. Do this step as its own card once the first one has run.";
  if (!beforePath) return "the ERP has no page the AI can read for this record, so it could not check the record is yours to change even after the first step runs. Do it in the ERP.";
  if (!beforePath.includes(relayToken(step))) return `the page the ERP would read here (${beforePath}) is not the record this step changes, so approving it would not check that record is yours. Do this step as its own card once the first one has run.`;
  return null;
}
