import { authedFetch } from './authed-fetch';

/** The customer's no-login live-tracking page for a delivery order (owner 2026-12-11). */
export function trackingLinkUrl(path: string, origin: string): string {
  return `${origin.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}

/** A cancelled order has no link; everything else gets its one live link (the same one on every copy). */
export function canShareTracking(status: string | null | undefined): boolean {
  return (status ?? '').toUpperCase() !== 'CANCELLED';
}

/** Get-or-create the DO's tracking link and put it on the clipboard. Throws when it cannot, so the caller shows why. */
export async function copyDeliveryTrackingLink(doId: string): Promise<string> {
  const { path } = await authedFetch<{ path: string }>(`/delivery-orders-mfg/${encodeURIComponent(doId)}/tracking-link`);
  const url = trackingLinkUrl(path, window.location.origin);
  await navigator.clipboard.writeText(url);
  return url;
}
