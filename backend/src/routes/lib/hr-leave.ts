import { LEAVE_TYPES, type LeaveHalf, type LeaveStatus } from "../../scm/shared/hr-attendance";

export type ClaimKind = "MEDICAL_CLAIM" | "DENTAL_CLAIM";
export type LeaveKind = LeaveStatus | ClaimKind;
export type LeaveGroup = "Medical" | "Annual" | "Unpaid" | "Other";

/** One row of the leave picker. `value` is what the form sends back. */
export type LeaveOption = {
  value: string;
  label: string;
  group: LeaveGroup;
  kind: LeaveKind;
  half: LeaveHalf | null;
  paid: boolean;
  claim: boolean;
  needsAttachment: boolean;
};

const CLAIM_LABEL: Record<ClaimKind, string> = { MEDICAL_CLAIM: "Medical Claim Only", DENTAL_CLAIM: "Dental Claim Only" };
const HALF_DAY_KINDS: ReadonlyArray<LeaveStatus> = ["ANNUAL_LEAVE", "EMERGENCY_LEAVE", "UNPAID_LEAVE"];
const GROUP_OF: Partial<Record<LeaveStatus, LeaveGroup>> = { MEDICAL_LEAVE: "Medical", ANNUAL_LEAVE: "Annual", EMERGENCY_LEAVE: "Annual", UNPAID_LEAVE: "Unpaid" };
const NEEDS_ATTACHMENT = new Set<LeaveKind>(["MEDICAL_LEAVE", "MEDICAL_CLAIM", "DENTAL_CLAIM"]);
const GROUP_ORDER: ReadonlyArray<LeaveGroup> = ["Medical", "Annual", "Unpaid", "Other"];

const leaveOption = (kind: LeaveStatus, half: LeaveHalf | null): LeaveOption => {
  const type = LEAVE_TYPES.find((t) => t.value === kind);
  return {
    value: half ? `${kind}:${half}` : kind,
    label: `${type?.label ?? kind}${half ? ` - ${half}` : ""}`,
    group: GROUP_OF[kind] ?? "Other",
    kind,
    half,
    paid: type?.paid ?? false,
    claim: false,
    needsAttachment: NEEDS_ATTACHMENT.has(kind),
  };
};
const claimOption = (kind: ClaimKind): LeaveOption => ({ value: kind, label: CLAIM_LABEL[kind], group: "Medical", kind, half: null, paid: true, claim: true, needsAttachment: true });

/** Every choice in the leave picker, grouped Medical / Annual / Unpaid / Other. */
export const LEAVE_OPTIONS: ReadonlyArray<LeaveOption> = [
  ...LEAVE_TYPES.flatMap((t) => [leaveOption(t.value, null), ...(HALF_DAY_KINDS.includes(t.value) ? [leaveOption(t.value, "AM"), leaveOption(t.value, "PM")] : [])]),
  claimOption("MEDICAL_CLAIM"),
  claimOption("DENTAL_CLAIM"),
].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));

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
export function parseLeaveRequest(leaveType: string, startDate: string, endDate: string, amountSen: number | null): LeaveParse {
  const option = LEAVE_OPTIONS.find((o) => o.value === leaveType);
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
 *  first later month whose payslip is not already approved or paid. */
export function claimPayrollPeriod(approvedYmd: string, closedPeriods: ReadonlySet<string>): string {
  let [y, m] = approvedYmd.slice(0, 7).split("-").map(Number);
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
