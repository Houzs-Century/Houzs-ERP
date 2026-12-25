import { useRef, useState } from "react";
import { Bell, Paperclip, X } from "lucide-react";
import { RemovableChip, cn } from "./kit";
import { REMINDER_OPTIONS, type Reminder } from "../../lib/meetings";
import { BTN, FIELD_BOX, FIELD_HINT, FIELD_LABEL, ICON_BTN, LABEL_ROW, chip } from "./meeting-styles";

const NEW_REMINDER_MIN = 1440;
const MAX_ATTACHMENT_MB = 25;
const MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_MB * 1024 * 1024;
const MAX_ATTACHMENTS = 10;

export function RemindersField({ reminders, onChange, className }: { reminders: Reminder[]; onChange: (reminders: Reminder[]) => void; className?: string }) {
  return (
    <div className={cn(FIELD_LABEL, className)}>
      <span className={LABEL_ROW}><Bell size={14} className="text-ink-muted" aria-hidden="true" />Reminders</span>
      {reminders.map((rm, i) => (
        <div key={i} className="flex flex-wrap items-center gap-1.5">
          <select aria-label="Reminder time" className={cn(FIELD_BOX, "field-select")} value={rm.min} onChange={(event) => onChange(reminders.map((x, j) => (j === i ? { ...x, min: Number(event.target.value) } : x)))}>
            {REMINDER_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          {(["erp", "email"] as const).map((c) => (
            <button key={c} type="button" className={chip(rm.ch.includes(c))} onClick={() => onChange(reminders.map((x, j) => (j === i ? { ...x, ch: x.ch.includes(c) ? x.ch.filter((y) => y !== c) : [...x.ch, c] } : x)))}>{c === "erp" ? "ERP" : "Email"}</button>
          ))}
          <button type="button" aria-label="Remove reminder" className={ICON_BTN} onClick={() => onChange(reminders.filter((_, j) => j !== i))}><X size={15} /></button>
        </div>
      ))}
      <button type="button" className="tap h-8 self-start text-[12px] font-semibold text-primary" onClick={() => onChange([...reminders, { min: NEW_REMINDER_MIN, ch: ["erp", "email"] }])}>+ Add reminder</button>
    </div>
  );
}

export function AttachmentsField({ files, onChange, className }: { files: File[]; onChange: (files: File[]) => void; className?: string }) {
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const addFiles = (incomingFiles: FileList | File[]) => {
    const acceptedFiles = [...incomingFiles].filter((file) => file.size <= MAX_ATTACHMENT_BYTES);
    onChange([...files, ...acceptedFiles].slice(0, MAX_ATTACHMENTS));
  };
  return (
    <div className={cn("flex flex-col gap-2 rounded-lg border-[1.5px] border-dashed p-3 transition-colors", isDraggingFile ? "border-primary bg-primary-soft" : "border-transparent bg-surface-2", className)}
      onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; if (!isDraggingFile) setIsDraggingFile(true); }}
      onDragLeave={(event) => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setIsDraggingFile(false); }}
      onDrop={(event) => { event.preventDefault(); setIsDraggingFile(false); addFiles(event.dataTransfer.files); }}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className={cn(LABEL_ROW, "text-[13px] font-medium text-ink")}><Paperclip size={14} className="text-ink-muted" aria-hidden="true" />Attachments</div>
          <div className={cn(FIELD_HINT, isDraggingFile && "font-medium text-primary")}>{isDraggingFile ? "Drop to attach" : `Any file, up to ${MAX_ATTACHMENT_MB} MB each. Drop them here.`}</div>
        </div>
        <input ref={fileRef} type="file" multiple hidden onChange={(event) => { if (event.target.files) addFiles(event.target.files); event.target.value = ""; }} />
        <button type="button" className={BTN} onClick={() => fileRef.current?.click()}><Paperclip size={15} />Attach</button>
      </div>
      {files.length > 0 && <div className="flex flex-wrap gap-1.5">{files.map((file, i) => <RemovableChip key={i} label={file.name} removeLabel={`Remove ${file.name}`} onRemove={() => onChange(files.filter((_, j) => j !== i))} />)}</div>}
    </div>
  );
}
