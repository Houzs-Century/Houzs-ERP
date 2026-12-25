import { cn } from "./kit";

export const FIELD_LABEL = "flex min-w-0 flex-col gap-1 text-[13px] font-medium text-ink";
export const FIELD_BOX = "tap h-8 rounded-md border border-border bg-surface px-3 text-[13px] font-normal text-ink placeholder:text-ink-muted focus:border-primary focus:outline-none";
export const FIELD_HINT = "text-[12px] font-normal text-ink-muted";
export const LABEL_ROW = "inline-flex items-center gap-1.5";
export const BTN = "tap inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-surface px-3.5 text-[13px] font-medium text-ink hover:bg-surface-2 disabled:opacity-50";
export const ICON_BTN = "inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2";
export const CHIP = "tap inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium";
export const chip = (on: boolean) => cn(CHIP, on ? "border-primary bg-primary-soft text-primary-ink" : "border-border bg-surface text-ink");
