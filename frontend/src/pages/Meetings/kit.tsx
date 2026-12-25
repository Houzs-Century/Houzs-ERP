import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { X } from "lucide-react";
import { api as houzsApi } from "../../api/client";
import { TabStrip as HouzsTabStrip } from "../../components/TabStrip";
import { useRefreshMeetingsUnread } from "../../hooks/useAmendmentApprovals";
import { useBranding } from "../../hooks/useBranding";
import { HOUZS_COMPANY_CODE } from "../../lib/branding";
import { openLoadedTab as houzsOpenLoadedTab } from "../../lib/openLoadedTab";
import { cn } from "../../lib/utils";
import { canPreviewType } from "../MailCenter/mail-attach-preview";
import { DateField as HouzsDateField } from "../../vendor/scm/components/DateField";
import "./meetings.css";

export { canPreviewType, cn, useRefreshMeetingsUnread };

/** The ERP's name on the Meetings page: "Houzs ERP", or "2990s" for the 2990 company (owner 2026-12-13). */
export function useErpName(): string {
  const { companyCode } = useBranding();
  return companyCode === HOUZS_COMPANY_CODE ? "Houzs ERP" : "2990s";
}

/** The error's own sentence, or `fallback`. */
export const errorText = (error: unknown, fallback?: string): string => (error instanceof Error ? error.message : fallback ?? String(error));

/** Tailwind's sm breakpoint as a media query: a phone. */
export const PHONE_QUERY = "(max-width: 639px)";
const DESKTOP_QUERY = "(min-width: 1024px)";

/** Whether `query` matches now, following changes. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const mediaQueryList = window.matchMedia(query);
    mediaQueryList.addEventListener("change", onChange);
    return () => mediaQueryList.removeEventListener("change", onChange);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}

/** Tailwind's lg breakpoint and up. */
export const useIsDesktop = (): boolean => useMediaQuery(DESKTOP_QUERY);

/** The person asked the system for less motion. */
export const prefersReducedMotion = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The few pieces the Meetings page takes from Houzs ERP, in one file so every other file in this folder stays a copy of
 * the Houzs IT Hub's `frontend/src/pages/meetings` (token classes mapped to Houzs tokens, prose comments
 * dropped, the phone filter sheet drawn without the motion library):
 *   api, openLoadedTab - Houzs's API client and new-tab opener, calling the `/api/meetings` relay.
 *   TabStrip, DateField - Houzs's page tabs and date field.
 *   useRefreshMeetingsUnread - the sidebar and phone badge query.
 *   useErpName - this system's name for the signed-in company (Houzs ERP, or 2990s).
 *   useMediaQuery, useIsDesktop, PHONE_QUERY, prefersReducedMotion - layout and motion in JS.
 *   meetings.css - the sheet keyframes, `tap` and `field-select` the copied files use by name.
 *
 * Calls to the `/api/meetings` relay. Reads skip the client's GET cache so the minute poll sees new bookings.
 */
export const api = {
  get: <T,>(path: string) => houzsApi.get<T>(path, { signal: new AbortController().signal }),
  post: <T = unknown,>(path: string, body?: unknown) => houzsApi.post<T>(path, body),
  patch: <T = unknown,>(path: string, body?: unknown) => houzsApi.patch<T>(path, body ?? {}),
  postForm: <T = unknown,>(path: string, form: FormData) => houzsApi.postForm<T>(path, form),
  fetchBlobUrl: (path: string, mime?: string) => houzsApi.fetchBlobUrl(path, mime),
  downloadFile: (path: string, fallbackName: string) => houzsApi.downloadFile(path, fallbackName),
};

/** Opens what `load` fetches in a new tab and frees it after `keepMs`. */
export const openLoadedTab = (load: () => Promise<string>, keepMs: number): Promise<void> => houzsOpenLoadedTab(load, keepMs, null);

/** The page's sub-tabs; an option with `show: false` is hidden. */
export function TabStrip<T extends string>(props: { value: T; onChange: (value: T) => void; options: { value: T; label: string; show?: boolean }[]; className?: string }) {
  return <HouzsTabStrip value={props.value} onChange={props.onChange} options={props.options} className={props.className} />;
}

/** Houzs's date field, yyyy-mm-dd in and out. */
export function DateField(props: { value: string; onChange: (value: string) => void; fullWidth?: boolean; min?: string; "aria-label"?: string }) {
  return <HouzsDateField value={props.value} onChange={props.onChange} min={props.min} fullWidth={props.fullWidth} aria-label={props["aria-label"]} />;
}

/** A chip with an x that removes it. */
export function RemovableChip({ label, removeLabel, onRemove, className }: { label: ReactNode; removeLabel: string; onRemove: () => void; className?: string }) {
  return (
    <span className={cn("inline-flex h-7 items-center gap-1 rounded-full bg-primary-soft pl-2.5 pr-1 text-[12px] text-primary-ink", className)}>
      {label}
      <button type="button" aria-label={removeLabel} className="tap inline-flex items-center justify-center rounded-full p-0.5" onClick={onRemove}><X size={13} /></button>
    </span>
  );
}
