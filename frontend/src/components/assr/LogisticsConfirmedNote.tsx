import { fmtDate } from "@2990s/shared";

/* Owner 2026-10-26: Service keys the date it wants (a request); the leg waits in
   Delivery Planning's Pending Schedule until Logistics confirms a date there, and
   the confirmed date shows back here. Owner 2026-12-07: once the leg is delivered
   (crew POD or the board's Delivered mark) the case says so. Shared by the desktop
   and phone case pages. */
export function logisticsConfirmedText(
  requested: string | null | undefined,
  confirmed: string | null | undefined,
  delivered: string | null | undefined,
): string {
  if (delivered) return `Delivered ${fmtDate(delivered)} (Delivery Planning).`;
  if (confirmed) return `Logistics confirmed ${fmtDate(confirmed)}.`;
  return requested
    ? "Waiting for Logistics to confirm this date (Delivery Planning, Pending Schedule)."
    : "Set the date you want; Logistics confirms it in Delivery Planning.";
}

export function LogisticsConfirmedNote({ requested, confirmed, delivered }: {
  requested: string | null | undefined; confirmed: string | null | undefined; delivered: string | null | undefined;
}) {
  const settled = Boolean(confirmed || delivered);
  return (
    <div className={settled ? "rounded-md bg-primary-soft/50 px-3 py-2 text-[11.5px] font-semibold text-primary" : "rounded-md bg-bg/60 px-3 py-2 text-[11.5px] leading-relaxed text-ink-secondary"}>
      {logisticsConfirmedText(requested, confirmed, delivered)}
    </div>
  );
}
