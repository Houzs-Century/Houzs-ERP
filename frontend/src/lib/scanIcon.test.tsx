import { readFileSync } from 'node:fs';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AuthUser } from '../types';
import { canScanAwb } from '../auth/salesAccess';
import { destinationScreen } from '../mobile/MobileApp';
import { onInstallAvailability, registerPwa } from '../pwa';
import { openedFromScanIcon, useScanHomeIcon } from './scanIcon';

const Page = () => { useScanHomeIcon(); return null; };
const manifestLink = () => document.head.querySelector('link[rel="manifest"]')?.getAttribute('href');
afterEach(() => { cleanup(); document.head.innerHTML = ''; });

it('offers Houzs Scan only while the scan page is open', () => {
  document.head.innerHTML = '<link rel="manifest" href="/manifest.webmanifest"><meta name="apple-mobile-web-app-title" content="Houzs ERP">';
  const { unmount } = render(<Page />);
  expect(manifestLink()).toBe('/scan.webmanifest');
  expect(document.head.querySelector('meta')?.getAttribute('content')).toBe('Houzs Scan');
  unmount();
  expect(manifestLink()).toBe('/manifest.webmanifest');
  expect(document.head.querySelector('meta')?.getAttribute('content')).toBe('Houzs ERP');
});

it('keeps the Install Houzs ERP card away while the browser would install Houzs Scan', () => {
  registerPwa();
  const offered = vi.fn();
  const off = onInstallAvailability(offered);
  const browserOffers = () => window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true }));
  browserOffers();
  expect(offered).toHaveBeenLastCalledWith(true);
  const { unmount } = render(<Page />);
  browserOffers();
  expect(offered).toHaveBeenLastCalledWith(false);
  unmount();
  browserOffers();
  expect(offered).toHaveBeenLastCalledWith(true);
  off();
});

it('opens the scan page from the icon, as an app apart from Houzs ERP', () => {
  const read = (file: string) => JSON.parse(readFileSync(`public/${file}`, 'utf8')) as { id?: string; start_url: string; scope: string };
  const scan = read('scan.webmanifest');
  expect(destinationScreen(scan.start_url, '')).toEqual({ t: 'awb-scan' });
  expect(openedFromScanIcon(new URL(scan.start_url, 'https://x').search)).toBe(true);
  expect(scan.id).not.toBe(read('manifest.webmanifest').start_url);
});

const who = (over: Partial<AuthUser>): AuthUser => ({ permissions: [], position_capabilities: [], ...over }) as AuthUser;
it.each([
  ['Load', who({ position_capabilities: ['scm.do.load'] }), true],
  ['Courier manage', who({ position_capabilities: ['scm.do.courier_manage'] }), true],
  ['everything', who({ permissions: ['*'] }), true],
  ['only the DO pages', who({ permissions: ['scm.access'] }), false],
])('a person with %s: %s', (_, user, may) => expect(canScanAwb(user)).toBe(may));
