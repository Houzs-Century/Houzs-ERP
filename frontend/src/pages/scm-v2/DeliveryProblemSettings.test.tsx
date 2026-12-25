import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeliveryProblemConfig } from '../../vendor/scm/lib/delivery-problem-queries';

const h = vi.hoisted(() => ({
  config: null as DeliveryProblemConfig | null,
  saveFlow: vi.fn(),
  saveReasons: vi.fn(),
}));

vi.mock('../../components/Layout', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../../vendor/scm/lib/dates', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  todayMyt: () => '2026-12-20',
}));
vi.mock('../../vendor/scm/components/DateField', () => ({
  DateField: ({ value, onChange, disabled, 'aria-label': label }: { value: string; onChange: (v: string) => void; disabled?: boolean; 'aria-label'?: string }) => (
    <input aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock('../../vendor/scm/lib/delivery-problem-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/delivery-problem-queries')>()),
  useDeliveryProblemConfig: () => ({ data: h.config, isError: false, isLoading: false }),
  useSaveDeliveryInvoiceFlow: () => ({ mutate: h.saveFlow, isPending: false }),
  useSaveProblemReasons: () => ({ mutate: h.saveReasons, isPending: false }),
}));

import { DeliveryProblemSettings, flowStateText, reasonListProblem } from './DeliveryProblemSettings';

const config = (over: Partial<DeliveryProblemConfig> = {}): DeliveryProblemConfig => ({
  flow: { enabled: false, fromDate: null, activeToday: false },
  reasons: [
    { code: 'gate_shut', label: 'Gate shut', needsNote: false, active: true, sortOrder: 10 },
    { code: 'other', label: 'Other', needsNote: true, active: true, sortOrder: 20 },
  ],
  customReasons: true, canSettle: false, canEditReasons: true, canSwitch: true,
  ...over,
});

beforeEach(() => { h.config = config(); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('flowStateText / reasonListProblem', () => {
  it('says where the switch stands', () => {
    expect(flowStateText({ enabled: false, fromDate: null, activeToday: false }, '2026-12-20')).toBe('Off. Sales invoices are raised as before.');
    expect(flowStateText({ enabled: true, fromDate: '2026-12-22', activeToday: false }, '2026-12-20')).toMatch(/^Starts on /);
    expect(flowStateText({ enabled: true, fromDate: '2026-12-15', activeToday: true }, '2026-12-20')).toMatch(/^On since /);
  });

  it('a list needs words on every reason, no repeat, and one reason switched on', () => {
    expect(reasonListProblem([])).toBe('The list needs at least one reason.');
    expect(reasonListProblem([{ label: ' ', active: true }])).toBe('Reason 1 has no words.');
    expect(reasonListProblem([{ label: 'Gate', active: true }, { label: 'gate ', active: true }])).toBe('"gate" is in the list twice.');
    expect(reasonListProblem([{ label: 'Gate', active: false }])).toBe('Keep at least one reason switched on.');
    expect(reasonListProblem([{ label: 'Gate', active: true }, { label: 'Rain', active: false }])).toBeNull();
  });
});

describe('the switch', () => {
  it('Finance switches it on from a start day, never a past one', () => {
    render(<DeliveryProblemSettings />);
    expect(screen.getByTestId('flow-state').textContent).toBe('Off. Sales invoices are raised as before.');
    fireEvent.click(screen.getByRole('switch', { name: 'Delivery to invoice on' }));
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(screen.getByText('Pick the day the flow starts.')).toBeTruthy();
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Delivery to invoice starts on'), { target: { value: '2026-12-19' } });
    expect(screen.getByText('The start day cannot be in the past.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Delivery to invoice starts on'), { target: { value: '2027-01-01' } });
    fireEvent.click(save);
    expect(h.saveFlow).toHaveBeenCalledWith({ enabled: true, fromDate: '2027-01-01' });
  });

  it('a start day already reached cannot be moved; switching off keeps working', () => {
    h.config = config({ flow: { enabled: true, fromDate: '2026-12-15', activeToday: true } });
    render(<DeliveryProblemSettings />);
    expect((screen.getByLabelText('Delivery to invoice starts on') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/cannot be moved once reached/)).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Delivery to invoice on' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(h.saveFlow).toHaveBeenCalledWith({ enabled: false, fromDate: null });
  });

  it('says what happens to an invoice or a return credit note someone cancels', () => {
    render(<DeliveryProblemSettings />);
    expect(screen.getByText(/someone cancels is not raised again by itself: Finance raises it when it is due/)).toBeTruthy();
  });

  it('only Finance sees the switch', () => {
    h.config = config({ canSwitch: false });
    render(<DeliveryProblemSettings />);
    expect(screen.getByRole('heading', { name: 'Delivery to Invoice' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Delivery to invoice on' })).toBeNull();
    expect(screen.getByText('Only Finance can switch this.')).toBeTruthy();
  });
});

describe('the Problem list', () => {
  it('renames, adds, orders and switches off reasons, then saves the whole list', () => {
    render(<DeliveryProblemSettings />);
    fireEvent.change(screen.getByLabelText('Reason 1'), { target: { value: 'Gate locked' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Other switched on' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add reason' }));
    fireEvent.change(screen.getByLabelText('Reason 3'), { target: { value: 'Rain' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move reason 3 up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save list' }));
    expect(h.saveReasons).toHaveBeenCalledWith([
      { code: 'gate_shut', label: 'Gate locked', needsNote: false, active: true },
      { code: null, label: 'Rain', needsNote: false, active: true },
      { code: 'other', label: 'Other', needsNote: true, active: false },
    ]);
  });

  it('a new reason can be removed before saving; a saved one only switched off', () => {
    render(<DeliveryProblemSettings />);
    expect(screen.queryByRole('button', { name: /Remove new reason/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add reason' }));
    expect(screen.getByText('Reason 3 has no words.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save list' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove new reason 3' }));
    expect(screen.getAllByTestId('problem-reason-row')).toHaveLength(2);
  });

  it('a caller outside Operation and Purchasing reads the list only', () => {
    h.config = config({ canEditReasons: false, customReasons: false });
    render(<DeliveryProblemSettings />);
    expect(screen.getByText('Built-in list')).toBeTruthy();
    expect((screen.getByLabelText('Reason 1') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save list' })).toBeNull();
    expect(screen.getByText('Only Operation and Purchasing can change this list.')).toBeTruthy();
  });
});
