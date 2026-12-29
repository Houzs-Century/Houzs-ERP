import { useEffect } from 'react';
import { holdErpInstall } from '../pwa';

const SWAPS: ReadonlyArray<[selector: string, attribute: string, value: string]> = [
  ['link[rel="manifest"]', 'href', '/scan.webmanifest'],
  ['link[rel="apple-touch-icon"]', 'href', '/scan-icon-180.png'],
  ['meta[name="apple-mobile-web-app-title"]', 'content', 'Houzs Scan'],
  ['meta[name="application-name"]', 'content', 'Houzs Scan'],
];

/** While the scan page is open, "Add to Home screen" adds Houzs Scan, which opens that page, instead of Houzs ERP. */
export function useScanHomeIcon(): void {
  useEffect(() => {
    const undo = SWAPS.flatMap(([selector, attribute, value]) => {
      const el = document.head.querySelector(selector);
      if (!el) return [];
      const was = el.getAttribute(attribute) ?? '';
      el.setAttribute(attribute, value);
      return [() => el.setAttribute(attribute, was)];
    });
    undo.push(holdErpInstall());
    return () => undo.forEach((put) => put());
  }, []);
}

/** Whether the page was opened from the Houzs Scan icon, by the `start_url` of `/scan.webmanifest`. */
export const openedFromScanIcon = (search: string): boolean => new URLSearchParams(search).get('from') === 'icon';
