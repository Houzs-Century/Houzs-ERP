import type { Env } from "../types";
import { fmtDate } from "../scm/shared/format";
import { scopedEmployeeIds } from "../routes/lib/hr-confirmer-scope";
import { uplineChainSteps } from "./orgScope";
import { usersHoldingPermission, usersOnDeskFor } from "./permissionHolders";
import { postPersonalNotice } from "./personalNotice";

export const HR_REVIEW_PERMISSION = {
  leave: "hr.leave.approve",
  punch: "hr.punch.approve",
  ot: "hr.ot.confirm",
} as const;

export type HrRequestKind = keyof typeof HR_REVIEW_PERMISSION;

const COMPUTER_MENU = "On a computer: HR, then Employees & Attendance, then";
const WHERE: Record<HrRequestKind, string> = {
  leave: `${COMPUTER_MENU} Leave. On the phone: Punch In / Out, then Leave.`,
  punch: `${COMPUTER_MENU} Make-up Punches. On the phone: Punch In / Out, then Fix.`,
  ot: `${COMPUTER_MENU} OT Requests. On the phone: Punch In / Out, then Overtime.`,
};

const WORDS: Record<HrRequestKind, { toDo: string; noun: string; yes: string; no: string }> = {
  leave: { toDo: "Leave to approve", noun: "Leave", yes: "approved", no: "not approved" },
  punch: { toDo: "Make-up punch to approve", noun: "Make-up punch", yes: "approved", no: "not approved" },
  ot: { toDo: "Overtime to confirm", noun: "Overtime", yes: "confirmed", no: "not confirmed" },
};
const CLAIM_WORDS = { toDo: "Claim to approve", noun: "Claim", yes: "approved", no: "not approved" };

export const hrDates = (from: string, to: string) => (from === to ? fmtDate(from) : `${fmtDate(from)} to ${fmtDate(to)}`);

export type HrDates = { from: string; to: string; times: string | null; claim: boolean };

const when = (d: HrDates) => `${hrDates(d.from, d.to)}${d.times ? ` ${d.times}` : ""}`;

const noticeSource = (side: "do" | "mine", q: { kind: HrRequestKind; companyId: number; requestId: number; dates: HrDates }) =>
  `hr_request:${q.companyId}:${q.kind}:${side}:${q.requestId}:${q.dates.from.slice(0, 7)}`;

/**
 * The requester's direct manager when that manager may decide it, else the desk
 * that may. Never the requester; a limited approver only for their employees.
 */
export async function hrRequestApprovers(
  env: Env,
  q: { kind: HrRequestKind; companyId: number; employeeId: number; requesterId: number },
): Promise<number[]> {
  const permission = HR_REVIEW_PERMISSION[q.kind];
  const company = { companyId: q.companyId };
  const mayDecide = (id: number) => {
    if (id === q.requesterId) return false;
    const scope = scopedEmployeeIds(id);
    return !scope || scope.has(q.employeeId);
  };

  const manager = (await uplineChainSteps(env, q.requesterId, 1)).at(0)?.userId;
  if (manager != null && mayDecide(manager)) {
    const [named, wildcard] = await Promise.all([
      usersHoldingPermission(env, permission, company),
      usersHoldingPermission(env, "*", company),
    ]);
    if (named.includes(manager) || wildcard.includes(manager)) return [manager];
  }

  const desk = await usersOnDeskFor(env, permission, company);
  const able = desk.userIds.filter(mayDecide);
  if (able.length > 0 || !desk.byRole) return able;
  return (await usersHoldingPermission(env, "*", company)).filter(mayDecide);
}

/** Title and body carry the type and dates only, never the typed reason or a file name. */
export async function notifyHrRequestFiled(
  env: Env,
  q: { kind: HrRequestKind; companyId: number; requestId: number; employeeId: number; requesterId: number; employeeName: string; type: string; dates: HrDates },
): Promise<void> {
  try {
    const userIds = await hrRequestApprovers(env, q);
    const words = q.dates.claim ? CLAIM_WORDS : WORDS[q.kind];
    await postPersonalNotice(env, {
      userIds,
      category: "GENERAL",
      title: `${words.toDo}: ${q.employeeName}, ${when(q.dates)}`,
      body: `${q.employeeName} asked for ${q.type}, ${when(q.dates)}. Approve or reject it. ${WHERE[q.kind]}`,
      source: noticeSource("do", q),
    });
  } catch (e) {
    console.error("[hr-request] notify of a new request failed:", (e as Error).message);
  }
}

/** Tells whoever filed it, unless they decided it themselves. */
export async function notifyHrRequestDecided(
  env: Env,
  q: { kind: HrRequestKind; companyId: number; requestId: number; requesterId: number | null; reviewerId: number; approved: boolean; type: string; dates: HrDates; reason: string | null },
): Promise<void> {
  if (q.requesterId == null || q.requesterId === q.reviewerId) return;
  const words = q.dates.claim ? CLAIM_WORDS : WORDS[q.kind];
  const outcome = q.approved ? words.yes : words.no;
  const why = q.approved ? "" : q.reason ? ` Reason: ${q.reason}` : " No reason was given. Ask your approver.";
  await postPersonalNotice(env, {
    userIds: [q.requesterId],
    category: q.approved ? "GENERAL" : "WARNING",
    title: `${words.noun} ${outcome}: ${when(q.dates)}`,
    body: `Your ${q.type} for ${when(q.dates)} was ${outcome}.${why}`,
    source: noticeSource("mine", q),
  });
}
