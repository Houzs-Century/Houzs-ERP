import { useRef } from "react";
import { api } from "../../api/client";
import { prepareImageForUpload } from "../../lib/imagePipeline";
import { leaveTypeLabel } from "../../vendor/shared/hr-attendance";

export const LEAVE_URL = "/api/attendance/leave";
export const LEAVE_FILE_MAX_COUNT = 5;
export const LEAVE_FILE_MAX_BYTES = 5 * 1024 * 1024;

export type LeaveOption = { value: string; label: string; group: string; kind: string; half: string | null; paid: boolean; claim: boolean; needsAttachment: boolean };
export type LeaveSettingsInfo = { source: "hris" | "hris-stale" | "builtin"; failure: string | null; fetchedAt: string | null; notices: string[] };

const FAILURE_TEXT: Record<string, string> = {
  "no-key": "HRMS is not connected yet (no key set in ERP).",
  unauthorized: "HRMS refused the key: it does not match the one in HRMS.",
  "not-configured": "HRMS has no key set up yet.",
  timeout: "HRMS did not answer in time.",
  "bad-reply": "HRMS sent an answer ERP could not read.",
  error: "HRMS could not be reached.",
};

/** The line HR sees above the leave list: which list the leave picker is using, and why. */
export function leaveSettingsLine(s: LeaveSettingsInfo): { tone: "ok" | "warn"; text: string } {
  if (s.source === "hris") return { tone: "ok", text: "Leave types come from HRMS (Leave > Leave types). Change them there." };
  const why = FAILURE_TEXT[s.failure ?? "error"] ?? FAILURE_TEXT.error;
  if (s.source === "hris-stale") return { tone: "warn", text: `${why} Showing the last leave types read from HRMS.` };
  return { tone: "warn", text: `${why} Using ERP's built-in leave types, which HRMS changes do not reach.` };
}

export type LeaveItem = {
  id: number;
  leaveStatus: string;
  half: string | null;
  option: string;
  startDate: string;
  endDate: string;
  reason: string;
  status: string;
  rejectReason: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  attachments: { name: string; type: string }[];
  claimAmountSen: number | null;
  payrollPeriod: string | null;
};
export type LeaveDraft = { option: LeaveOption | null; start: string; end: string; reason: string; amountRm: string; files: File[] };

export const leaveLabel = (item: { option: string; leaveStatus: string; half: string | null }, types: ReadonlyArray<LeaveOption>): string =>
  types.find((t) => t.value === item.option)?.label ?? `${leaveTypeLabel(item.leaveStatus)}${item.half ? ` - ${item.half}` : ""}`;

/** Days a request takes: none for a claim, half for AM / PM, else the inclusive range. */
export function leaveDays(item: { startDate: string; endDate: string; half: string | null; claimAmountSen: number | null }): number {
  if (item.claimAmountSen != null) return 0;
  if (item.half) return 0.5;
  return Math.round((Date.parse(`${item.endDate}T00:00:00Z`) - Date.parse(`${item.startDate}T00:00:00Z`)) / 86400000) + 1;
}

export function leaveGroups(types: ReadonlyArray<LeaveOption>): { group: string; options: LeaveOption[] }[] {
  const out: { group: string; options: LeaveOption[] }[] = [];
  for (const t of types) {
    const g = out.find((x) => x.group === t.group);
    if (g) g.options.push(t);
    else out.push({ group: t.group, options: [t] });
  }
  return out;
}

const sen = (rm: string): number => Math.round(Number(rm.replace(/,/g, "").trim()) * 100);

/** Why this draft cannot be sent yet, or null when it can. */
export function leaveDraftProblem(d: LeaveDraft): string | null {
  if (!d.option) return "Pick the kind of leave.";
  if (!d.start || !d.end) return d.option.claim ? "Pick the date on the receipt." : "Pick the first and last day.";
  if (d.end < d.start) return "The last day is before the first day.";
  if (d.option.claim && !(sen(d.amountRm) > 0)) return "Enter the amount on the receipt.";
  if (d.option.needsAttachment && d.files.length === 0) return `${d.option.label} needs a photo or file of the ${d.option.claim ? "receipt" : "medical certificate"}.`;
  if (d.files.length > LEAVE_FILE_MAX_COUNT) return `Attach at most ${LEAVE_FILE_MAX_COUNT} files.`;
  if (d.files.some((f) => !f.type.startsWith("image/") && f.type !== "application/pdf")) return "Attach photos (JPEG, PNG, WebP) or PDF files only.";
  return null;
}

/** Send a leave request with its attachments. Photos are shrunk first, so a phone camera shot fits the 5 MB limit. */
export async function submitLeave(d: LeaveDraft): Promise<void> {
  if (!d.option) throw new Error("Pick the kind of leave.");
  const oneDay = d.option.half != null || d.option.claim;
  const form = new FormData();
  form.append("leaveType", d.option.value);
  form.append("startDate", d.start);
  form.append("endDate", oneDay ? d.start : d.end);
  form.append("reason", d.reason);
  if (d.option.claim) form.append("amountSen", String(sen(d.amountRm)));
  for (const f of d.files) {
    const small = f.type.startsWith("image/") ? (await prepareImageForUpload(f, { maxDimension: 1600, quality: 0.8 })).file : f;
    if (small.size > LEAVE_FILE_MAX_BYTES) throw new Error(`${f.name} is over 5 MB. Attach a smaller file.`);
    form.append("files", small, f.name);
  }
  await api.postForm(LEAVE_URL, form);
}

export async function openLeaveAttachment(id: number, n: number, type: string): Promise<void> {
  const url = await api.fetchBlobUrl(`${LEAVE_URL}/${id}/attachment/${n}`, type);
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener";
  a.click();
}

export function LeaveFilePicker({ files, onChange, buttonClassName, hint, compactRow }: { files: File[]; onChange: (files: File[]) => void; buttonClassName: string; hint: string; compactRow: boolean }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const add = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (picked.length) onChange([...files, ...picked].slice(0, LEAVE_FILE_MAX_COUNT));
  };
  const hidden: React.CSSProperties = { display: "none" };
  const pick: React.CSSProperties | undefined = compactRow ? { flex: "1 1 0", width: "auto", minWidth: 0, height: 40, fontSize: 13, padding: "0 6px" } : undefined;
  const drop: React.CSSProperties | undefined = compactRow ? { width: "auto", height: 30, fontSize: 12, padding: "0 10px" } : undefined;
  return (
    <div>
      <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple style={hidden} onChange={add} aria-label="Upload file input" />
      <input ref={photoRef} type="file" accept="image/*" multiple style={hidden} onChange={add} aria-label="Photo input" />
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" style={hidden} onChange={add} aria-label="Take photo input" />
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        <button type="button" className={buttonClassName} style={pick} onClick={() => fileRef.current?.click()}>Upload file</button>
        <button type="button" className={buttonClassName} style={pick} onClick={() => photoRef.current?.click()}>Photo</button>
        <button type="button" className={buttonClassName} style={pick} onClick={() => cameraRef.current?.click()}>Take photo</button>
      </div>
      <div style={{ fontSize: 11, marginTop: 4, opacity: 0.7 }}>{hint}</div>
      {files.map((f, i) => (
        <div key={`${f.name}-${i}`} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, marginTop: 4 }}>
          <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
          <button type="button" className={buttonClassName} style={drop} onClick={() => onChange(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`}>Remove</button>
        </div>
      ))}
    </div>
  );
}

export function LeaveAttachmentLinks({ item, className, onError }: { item: Pick<LeaveItem, "id" | "attachments">; className: string; onError: (message: string) => void }) {
  if (item.attachments.length === 0) return null;
  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", gap: 6 }}>
      {item.attachments.map((a, n) => (
        <button
          key={n}
          type="button"
          className={className}
          title={a.name}
          onClick={() => void openLeaveAttachment(item.id, n, a.type).catch(() => onError("Could not open that attachment. Please try again."))}
        >
          {a.type === "application/pdf" ? "PDF" : "Photo"} {n + 1}
        </button>
      ))}
    </span>
  );
}
