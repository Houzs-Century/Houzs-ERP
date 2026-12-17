import type { Env } from "../../types";
import { isPaidLeaveStatus } from "../../scm/shared/hr-attendance";
import {
  BUILTIN_LEAVE_SETTINGS,
  HRIS_CLAIM_CODE_TO_KIND,
  HRIS_LEAVE_CODE_TO_STATUS,
  buildLeaveOptions,
  type LeaveOption,
  type LeaveSettings,
} from "./hr-leave";

export const HRIS_LEAVE_TYPES_URL = "https://api.hris.houzscentury.com/integrations/erp/leave-types";
export const HRIS_SETTINGS_MIN_KEY_LENGTH = 32;
export const SETTINGS_FRESH_MS = 5 * 60_000;
export const SETTINGS_RETRY_MS = 60_000;
export const SETTINGS_TIMEOUT_MS = 3_000;

export type SettingsSource = "hris" | "hris-stale" | "builtin";
export type SettingsFailure = "no-key" | "unauthorized" | "not-configured" | "timeout" | "bad-reply" | "error";

export type LeaveOptionsResult = {
  options: ReadonlyArray<LeaveOption>;
  source: SettingsSource;
  failure: SettingsFailure | null;
  fetchedAt: string | null;
  notices: string[];
};

export class SettingsError extends Error {
  constructor(readonly failure: SettingsFailure) {
    super(failure);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

/** The HRIS reply as settings, or null when it is not version 1 with a usable list. Entries that are malformed are dropped. */
export function parseHrisLeaveSettings(raw: unknown): LeaveSettings | null {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.groups) || !Array.isArray(raw.leave_types)) return null;
  const groups = raw.groups.flatMap((g) => (isRecord(g) && str(g.key) && str(g.label) ? [{ key: String(g.key), label: String(g.label) }] : []));
  const leave_types = raw.leave_types.flatMap((t) =>
    isRecord(t) && str(t.code) && str(t.name) && str(t.group) && typeof t.order === "number"
      ? [{ code: String(t.code), name: String(t.name), paid: t.paid === true, half_day_allowed: t.half_day_allowed === true, attachment_required: t.attachment_required === true, group: String(t.group), order: t.order }]
      : [],
  );
  const claims = Array.isArray(raw.claim_choices) ? raw.claim_choices : [];
  const claim_choices = claims.flatMap((c) =>
    isRecord(c) && str(c.code) && str(c.name) && str(c.group) ? [{ code: String(c.code), name: String(c.name), group: String(c.group), receipt_required: c.receipt_required !== false }] : [],
  );
  return groups.length > 0 && leave_types.length > 0 ? { groups, leave_types, claim_choices } : null;
}

/** What HR should look at: HRIS types ERP cannot take (no status for them), and types whose paid flag differs from the payroll rule. */
export function settingsNotices(settings: LeaveSettings): string[] {
  const out: string[] = [];
  for (const t of settings.leave_types) {
    const status = HRIS_LEAVE_CODE_TO_STATUS[t.code];
    if (!status) out.push(`HRIS leave type "${t.name}" (code ${t.code}) is not offered in ERP yet: ERP cannot store it.`);
    else if (isPaidLeaveStatus(status) !== t.paid) out.push(`"${t.name}" is ${t.paid ? "paid" : "unpaid"} in HRIS, but ERP payroll still treats it as ${t.paid ? "unpaid" : "paid"}.`);
  }
  for (const c of settings.claim_choices) if (!HRIS_CLAIM_CODE_TO_KIND[c.code]) out.push(`HRIS claim choice "${c.name}" (code ${c.code}) is not offered in ERP yet: ERP cannot store it.`);
  return out;
}

/** One read of the HRIS settings. Throws SettingsError with the reason when it cannot be had. */
export async function fetchHrisLeaveSettings(env: Env, fetchFn: typeof fetch): Promise<LeaveSettings> {
  const key = (env.HRIS_SETTINGS_KEY ?? "").trim();
  if (key.length < HRIS_SETTINGS_MIN_KEY_LENGTH) throw new SettingsError("no-key");
  const url = (env.HRIS_SETTINGS_URL ?? "").trim() || HRIS_LEAVE_TYPES_URL;
  let res: Response;
  try {
    res = await fetchFn(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(SETTINGS_TIMEOUT_MS) });
  } catch (e) {
    throw new SettingsError(e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "timeout" : "error");
  }
  if (res.status === 401) throw new SettingsError("unauthorized");
  if (res.status === 503) throw new SettingsError("not-configured");
  if (!res.ok) throw new SettingsError("error");
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new SettingsError("bad-reply");
  }
  const parsed = parseHrisLeaveSettings(body);
  if (!parsed) throw new SettingsError("bad-reply");
  return parsed;
}

let lastGood: { settings: LeaveSettings; at: number } | null = null;
let lastFailure: { failure: SettingsFailure; at: number } | null = null;

export function resetLeaveSettingsCache(): void {
  lastGood = null;
  lastFailure = null;
}

const currentFailure = (): SettingsFailure => (lastFailure as { failure: SettingsFailure } | null)?.failure ?? "error";
const iso = (ms: number) => new Date(ms).toISOString();

/** The leave picker to use now. HRIS is read at most every five minutes and, after a failure, retried after one: the leave
 *  screen never waits on a dead HRIS. When HRIS cannot be read, the last good answer is kept; with none, the built-in list. */
export async function loadLeaveOptions(env: Env, nowMs: number, fetchFn: typeof fetch): Promise<LeaveOptionsResult> {
  if (lastGood && nowMs - lastGood.at < SETTINGS_FRESH_MS) return fromSettings(lastGood.settings, "hris", null, lastGood.at);
  if (!lastFailure || nowMs - lastFailure.at >= SETTINGS_RETRY_MS) {
    try {
      const settings = await fetchHrisLeaveSettings(env, fetchFn);
      lastGood = { settings, at: nowMs };
      lastFailure = null;
      return fromSettings(settings, "hris", null, nowMs);
    } catch (e) {
      lastFailure = { failure: e instanceof SettingsError ? e.failure : "error", at: nowMs };
    }
  }
  const failure = currentFailure();
  if (lastGood) return fromSettings(lastGood.settings, "hris-stale", failure, lastGood.at);
  return fromSettings(BUILTIN_LEAVE_SETTINGS, "builtin", failure, null);
}

function fromSettings(settings: LeaveSettings, source: SettingsSource, failure: SettingsFailure | null, at: number | null): LeaveOptionsResult {
  return { options: buildLeaveOptions(settings), source, failure, fetchedAt: at == null ? null : iso(at), notices: source === "builtin" ? [] : settingsNotices(settings) };
}
