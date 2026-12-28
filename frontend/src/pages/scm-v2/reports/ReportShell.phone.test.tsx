import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({ user: null, can: () => false, pageAccess: (k: string) => (['scm.finance', 'scm.finance.accounting', 'scm.finance.reports'].includes(k) ? 'full' : 'none') }),
}));
import { ReportShell } from './ReportShell';
import { ReportToolbar } from './reportParts';

const Where = () => { const l = useLocation(); return <output aria-label="address">{`${l.pathname}${l.search}`}</output>; };
const wide = window.matchMedia;
const screenIs = (phone: boolean) => Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: phone && query === '(max-width: 639px)', media: query, addEventListener: () => {}, removeEventListener: () => {} }) });
beforeEach(() => screenIs(true));
afterEach(() => { cleanup(); Object.defineProperty(window, 'matchMedia', { configurable: true, value: wide }); });

const report = (
  <MemoryRouter initialEntries={['/scm/accounting?tab=bs&from=2026-09-01&to=2026-09-30']}>
    <Routes><Route path="*" element={<><ReportShell report="bs"><p>body</p></ReportShell><Where /></>} /></Routes>
  </MemoryRouter>
);

test('on a phone the way between reports is one picker, by group, and it carries the dates in use', () => {
  render(report);
  const nav = screen.getByRole('navigation', { name: 'Reports' });
  expect(within(nav).queryAllByRole('link')).toEqual([]);
  const picker = within(nav).getByLabelText<HTMLSelectElement>('Report');
  expect(picker.selectedOptions.item(0)?.textContent).toBe('Balance sheet');
  expect([...picker.querySelectorAll('optgroup')].map((g) => g.label)).toContain('Statements');
  fireEvent.change(picker, { target: { value: 'rp' } });
  expect(screen.getByLabelText('address').textContent).toBe('/scm/accounting?tab=rp&from=2026-09-01&to=2026-09-30');
});

test('on a phone a report keeps its period in sight and the rest behind one button; a computer shows it all', () => {
  const bar = <ReportToolbar><span>December</span><span>Levels</span><span>Codes</span></ReportToolbar>;
  render(bar);
  expect(screen.getByText('December').closest('[hidden]')).toBeNull();
  expect(screen.getByText('Levels').closest('[hidden]')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Options' }));
  expect(screen.getByText('Levels').closest('[hidden]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Hide options' }));
  expect(screen.getByText('Codes').closest('[hidden]')).not.toBeNull();
  cleanup();
  screenIs(false);
  render(bar);
  expect(screen.queryByRole('button', { name: 'Options' })).toBeNull();
  expect(screen.getByText('Codes').closest('[hidden]')).toBeNull();
});
