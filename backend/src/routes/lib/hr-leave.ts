import { LEAVE_TYPES, type LeaveHalf, type LeaveStatus } from "../../scm/shared/hr-attendance";

export type ClaimKind = "MEDICAL_CLAIM" | "DENTAL_CLAIM";
export type LeaveKind = LeaveStatus | ClaimKind;

/** One row of the leave picker. `value` is what the form sends back. */
export type LeaveOption = {
  value: string;
  label: string;
  group: string;
  kind: LeaveKind;
  half: LeaveHalf | null;
  paid: boolean;
  claim: boolean;
  needsAttachment: boolean;
};

/** The leave settings in the shape HRIS serves them (Houzs-HRIS docs/erp-leave-settings.md). */
export type LeaveSettings = {
  groups: ReadonlyArray<{ key: string; label: string }>;
  leave_types: ReadonlyArray<{ code: string; name: string; paid: boolean; half_day_allowed: boolean; attachment_required: boolean; group: string; order: number }>;
  claim_choices: ReadonlyArray<{ code: string; name: string; group: string; receipt_required: boolean }>;
};

/** HRIS code to the ERP status stored on a leave request. The status is behind a database CHECK, so a code missing here cannot be offered. */
export const HRIS_LEAVE_CODE_TO_STATUS: Readonly<Partial<Record<string, LeaveStatus>>> = {
  annual: "ANNUAL_LEAVE",
  medical: "MEDICAL_LEAVE",
  hospitalisation: "HOSPITALISATION_LEAVE",
  compassionate: "COMPASSIONATE_LEAVE",
  birthday: "BIRTHDAY_LEAVE",
  emergency: "EMERGENCY_LEAVE",
  marriage: "MARRIAGE_LEAVE",
  maternity: "MATERNITY_LEAVE",
  paternity: "PATERNITY_LEAVE",
  unpaid: "UNPAID_LEAVE",
  oil: "OFF_IN_LIEU",
};
export const HRIS_CLAIM_CODE_TO_KIND: Readonly<Partial<Record<string, ClaimKind>>> = { medical: "MEDICAL_CLAIM", dental: "DENTAL_CLAIM" };

const CODE_OF_STATUS = Object.fromEntries(Object.entries(HRIS_LEAVE_CODE_TO_STATUS).map(([code, status]) => [status, code]));
const BUILTIN_GROUP: Partial<Record<LeaveStatus, string>> = { MEDICAL_LEAVE: "medical", ANNUAL_LEAVE: "annual", EMERGENCY_LEAVE: "annual", UNPAID_LEAVE: "unpaid" };
const builtinTakesHalfDay = (status: LeaveStatus): boolean => BUILTIN_GROUP[status] === "annual" || BUILTIN_GROUP[status] === "unpaid";

/** The list ERP used before HRIS served it: the fallback when HRIS cannot be read. */
export const BUILTIN_LEAVE_SETTINGS: LeaveSettings = {
  groups: [
    { key: "medical", label: "Medical" },
    { key: "annual", label: "Annual" },
    { key: "unpaid", label: "Unpaid" },
    { key: "other", label: "Other" },
  ],
  leave_types: LEAVE_TYPES.map((t, i) => ({
    code: CODE_OF_STATUS[t.value],
    name: t.label,
    paid: t.paid,
    half_day_allowed: builtinTakesHalfDay(t.value),
    attachment_required: t.value === "MEDICAL_LEAVE",
    group: BUILTIN_GROUP[t.value] ?? "other",
    order: (i + 1) * 10,
  })),
  claim_choices: [
    { code: "medical", name: "Medical Claim Only", group: "medical", receipt_required: true },
    { code: "dental", name: "Dental Claim Only", group: "medical", receipt_required: true },
  ],
};

/** Every picker choice for a settings list: group by group in the given order, each leave type
 *  (then its AM and PM when a half day is allowed) by `order`, then the group's claim choices.
 *  A code ERP has no status for is left out; the caller reports it. */
export function buildLeaveOptions(settings: LeaveSettings): LeaveOption[] {
  const out: LeaveOption[] = [];
  for (const g of settings.groups) {
    const types = settings.leave_types.filter((t) => t.group === g.key).sort((a, b) => a.order - b.order);
    for (const t of types) {
      const kind = HRIS_LEAVE_CODE_TO_STATUS[t.code];
      if (!kind) continue;
      const base = { group: g.label, kind, paid: t.paid, claim: false, needsAttachment: t.attachment_required };
      out.push({ ...base, value: kind, label: t.name, half: null });
      if (t.half_day_allowed) for (const half of ["AM", "PM"] as const) out.push({ ...base, value: `${kind}:${half}`, label: `${t.name} - ${half}`, half });
    }
    for (const c of settings.claim_choices.filter((x) => x.group === g.key)) {
      const kind = HRIS_CLAIM_CODE_TO_KIND[c.code];
      if (!kind) continue;
      out.push({ value: kind, label: c.name, group: g.label, kind, half: null, paid: true, claim: true, needsAttachment: c.receipt_required });
    }
  }
  return out;
}

/** The built-in picker. */
export const LEAVE_OPTIONS: ReadonlyArray<LeaveOption> = buildLeaveOptions(BUILTIN_LEAVE_SETTINGS);

export const isClaimKind = (kind: string): kind is ClaimKind => kind === "MEDICAL_CLAIM" || kind === "DENTAL_CLAIM";
export const leaveOptionValue = (kind: string, half: string | null): string => (half ? `${kind}:${half}` : kind);
export const leaveOptionLabel = (kind: string, half: string | null): string => LEAVE_OPTIONS.find((o) => o.value === leaveOptionValue(kind, half))?.label ?? kind;

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LEAVE_DAYS = 60;
const MAX_DAYS_BY_KIND: Partial<Record<LeaveKind, number>> = { MATERNITY_LEAVE: 98 };
export const MAX_CLAIM_SEN = 10_000_000;

export type LeaveParse =
  | { ok: true; option: LeaveOption; leaveStatus: LeaveKind; half: LeaveHalf | null; days: string[]; claimAmountSen: number | null }
  | { ok: false; message: string };

/** Validate a leave request and expand it to the inclusive list of ISO dates it
 *  covers. Leave can be filed for a past day, so there is no future-only rule.
 *  A half day and a claim sit on one date; a claim carries its amount. */
export function parseLeaveRequest(options: ReadonlyArray<LeaveOption>, leaveType: string, startDate: string, endDate: string, amountSen: number | null): LeaveParse {
  const option = options.find((o) => o.value === leaveType);
  if (!option) return { ok: false, message: "Pick the kind of leave." };
  if (!YMD.test(startDate) || !YMD.test(endDate)) return { ok: false, message: "Pick the first and last day." };
  if (endDate < startDate) return { ok: false, message: "The last day is before the first day." };
  if (option.half && endDate !== startDate) return { ok: false, message: "A half day is one day only." };
  if (option.claim && endDate !== startDate) return { ok: false, message: "A claim takes one date: the date on the receipt." };
  let claimAmountSen: number | null = null;
  if (option.claim) {
    if (amountSen == null || !Number.isInteger(amountSen) || amountSen <= 0) return { ok: false, message: "Enter the amount on the receipt." };
    if (amountSen > MAX_CLAIM_SEN) return { ok: false, message: "That amount is too large for one claim." };
    claimAmountSen = amountSen;
  }
  const days = eachDate(startDate, endDate);
  const cap = MAX_DAYS_BY_KIND[option.kind] ?? MAX_LEAVE_DAYS;
  if (days.length > cap) return { ok: false, message: `One request covers at most ${cap} days.` };
  return { ok: true, option, leaveStatus: option.kind, half: option.half, days, claimAmountSen };
}

/** Inclusive list of YYYY-MM-DD dates from start to end (UTC, so no TZ drift). */
export function eachDate(start: string, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (d <= last) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export const LEAVE_FILE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
export const LEAVE_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const LEAVE_FILE_MAX_COUNT = 5;
export type LeaveAttachment = { key: string; name: string; type: string; size: number };

/** Why these files cannot be attached, or null when they can. */
export function leaveFilesRefusal(option: LeaveOption, files: ReadonlyArray<{ type: string; size: number }>): string | null {
  if (option.needsAttachment && files.length === 0) return `${option.label} needs a photo or file of the ${option.claim ? "receipt" : "medical certificate"}.`;
  if (files.length > LEAVE_FILE_MAX_COUNT) return `Attach at most ${LEAVE_FILE_MAX_COUNT} files.`;
  if (files.some((f) => !LEAVE_FILE_TYPES[f.type] || f.size > LEAVE_FILE_MAX_BYTES)) return "Each file must be a photo (JPEG, PNG, WebP) or a PDF under 5 MB.";
  return null;
}

export function normalizeLeaveAttachments(raw: unknown): LeaveAttachment[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a: unknown) => {
    const o = a as Partial<LeaveAttachment> | null;
    return o && typeof o.key === "string" && typeof o.type === "string" ? [{ key: o.key, name: typeof o.name === "string" ? o.name : "file", type: o.type, size: Number(o.size) || 0 }] : [];
  });
}

/** The payroll month an approved claim is paid in: the approval month, or the
 *  first later month whose payslip is not already approved or paid. Never before
 *  the employee's first payroll month. */
export function claimPayrollPeriod(approvedYmd: string, closedPeriods: ReadonlySet<string>, firstPeriod: string | null): string {
  const own = approvedYmd.slice(0, 7);
  let [y, m] = (firstPeriod && firstPeriod > own ? firstPeriod : own).split("-").map(Number);
  for (let i = 0; i < 24; i++) {
    const period = `${y}-${String(m).padStart(2, "0")}`;
    if (!closedPeriods.has(period)) return period;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return `${y}-${String(m).padStart(2, "0")}`;
}
