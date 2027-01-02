import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeliveryProblem, DeliveryProblemConfig, DeliveryProblemList, UnpressedDelivery } from '../../vendor/scm/lib/delivery-problem-queries';

const h = vi.hoisted(() => ({
  list: null as DeliveryProblemList | null,
  config: undefined as DeliveryProblemConfig | undefined,
  views: [] as string[],
  count: vi.fn(),
  rescheduled: vi.fn(),
  cancelDo: vi.fn(async () => true),
  confirm: vi.fn(async () => true),
  notify: vi.fn(),
  canAny: vi.fn(() => true),
  access: 'edit',
}));

vi.mock('../../components/Layout', () => ({ PageHeader: ({ title, actions }: { title: string; actions?: import('react').ReactNode }) => <><h1>{title}</h1>{actions}</> }));
vi.mock('../../components/scm-v2/DoPodUpload', () => ({
  DoPodUpload: ({ h: d }: { h: { id: string; status: string } }) => <div data-testid="pod-upload">{`${d.id} ${d.status}`}</div>,
}));
vi.mock('../../vendor/scm/lib/delivery-problem-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/delivery-problem-queries')>()),
  useDeliveryProblems: (view: string) => { h.views.push(view); return { data: h.list, isError: false, isLoading: false }; },
  useDeliveryProblemConfig: () => ({ data: h.config }),
  useCountProblemDelivered: () => ({ mutate: h.count, isPending: false }),
  useMarkProblemRescheduled: () => ({ mutate: h.rescheduled, isPending: false }),
}));
vi.mock('../../components/assr/ReportCaseForm', () => ({
  ReportCaseForm: ({ issueId, onClose }: { issueId: string; onClose: () => void }) => (
    <div data-testid="case-form">{issueId}<button type="button" onClick={onClose}>Cancel</button></div>
  ),
}));
vi.mock('./use-do-cancel-action', () => ({ useDoCancelAction: () => ({ cancelDo: h.cancelDo, isPending: false }) }));
vi.mock('../../vendor/scm/components/ConfirmDialog', () => ({ useConfirm: () => h.confirm }));
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: (n: unknown) => h.notify(n) }));
vi.mock('../../auth/AuthContext', () => ({
  useAuth: () => ({ canAny: h.canAny, user: { position_name: 'Logistic Admin', department_name: 'Operation' }, can: () => false, pageAccess: () => h.access }),
}));

import { DriverProblems } from './DriverProblems';

const problem = (over: Partial<DeliveryProblem> = {}): DeliveryProblem => ({
  id: 'p1', state: 'decide', holdsInvoice: true, notDelivered: true, reattemptDate: null, doId: 'do-1', doNumber: 'HC-DO-001', doStatus: 'DISPATCHED',
  soDocNo: 'HC-SO-001', customer: 'Wong', kinds: ['gate_shut'], labels: ['Gate shut'], note: 'Nobody home',
  photoCount: 2, reportedAt: '2026-12-20T03:00:00Z', reportedBy: 'Driver Ali', caseId: null, caseNo: null, caseStage: null,
  resolution: null, resolvedAt: null, resolvedBy: null, resolutionNote: null, invoiceNumbers: [],
  ...over,
});

const listOf = (problems: DeliveryProblem[], over: Partial<DeliveryProblemList> = {}): DeliveryProblemList => ({
  problems, noPhoto: [], unpressed: [], flow: { enabled: true, fromDate: '2026-12-15', activeToday: true }, canSettle: true, ...over,
});

function renderPage(url = '/scm/driver-problems') {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const page = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}><DriverProblems /></MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(page());
  return { listReadsAgain: () => { view.rerender(page()); } };
}

beforeEach(() => {
  h.list = listOf([problem()]);
  h.config = undefined;
  h.views = [];
  h.cancelDo.mockResolvedValue(true);
  h.confirm.mockResolvedValue(true);
  h.canAny.mockReturnValue(true);
  h.access = 'edit';
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Delivery Problems', () => {
  it('lists a report with its reasons, note, delivery, order and who reported it', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'Delivery Problems' })).toBeTruthy();
    expect(screen.getByText('Gate shut')).toBeTruthy();
    expect(screen.getByText('Nobody home')).toBeTruthy();
    expect(screen.getByText('Not delivered: decide')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'HC-DO-001' }).getAttribute('href')).toBe('/scm/delivery-orders/do-1');
    expect(screen.getByRole('link', { name: 'HC-SO-001' }).getAttribute('href')).toBe('/scm/sales-orders/HC-SO-001');
    expect(screen.getByText(/by Driver Ali · 2 photos/)).toBeTruthy();
    expect(screen.getByText('Waiting for Operation')).toBeTruthy();
    expect(h.views).toContain('open');
  });

  it('groups the reports by what happened, then by problem in the Problem list order, with counts', () => {
    const reason = (code: string, label: string, sortOrder: number) => ({ code, label, needsNote: false, active: true, sortOrder });
    h.config = { reasons: [reason('damaged', 'Damaged', 10), reason('missing_part', 'Missing part', 20), reason('wrong_item', 'Wrong item or colour', 30)] } as DeliveryProblemConfig;
    h.list = listOf([
      problem(),
      problem({ id: 'p2', doNumber: 'HC-DO-002', holdsInvoice: false, notDelivered: false, kinds: ['wrong_item', 'missing_part'], labels: ['Wrong item or colour', 'Missing part'] }),
      problem({ id: 'p3', doNumber: 'HC-DO-003', holdsInvoice: false, notDelivered: false, kinds: ['damaged'], labels: ['Damaged'] }),
      problem({ id: 'p4', doNumber: 'HC-DO-004', holdsInvoice: false, notDelivered: false, kinds: ['missing_part'], labels: ['Missing part'] }),
    ]);
    renderPage();
    expect(screen.getAllByRole('heading').map((x) => x.textContent)).toEqual([
      'Delivery Problems',
      'Not delivered (1)', 'Gate shut (1)',
      'Reported after delivery (3)', 'Damaged (1)', 'Missing part (2)',
    ]);
    expect(screen.getAllByTestId('driver-problem').map((x) => x.textContent.match(/HC-DO-\d+/)?.[0])).toEqual(['HC-DO-001', 'HC-DO-003', 'HC-DO-002', 'HC-DO-004']);
    expect(screen.getByText('Wrong item or colour, Missing part')).toBeTruthy();
    expect(screen.getByText('The delivery did not go through.')).toBeTruthy();
  });

  it('the Decided tab reads the decided list', () => {
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: 'Decided' }));
    expect(h.views.at(-1)).toBe('done');
  });

  it('Count as delivered asks first, then decides and names the invoice raised', async () => {
    h.count.mockImplementation((_v: unknown, o: { onSuccess: (r: unknown) => void }) => o.onSuccess({ ok: true, invoiceNumber: 'HC-SI-010', invoiceStatus: 'invoiced' }));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Count as delivered' }));
    await waitFor(() => expect(h.count).toHaveBeenCalledWith({ id: 'p1', note: null }, expect.anything()));
    expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Count HC-DO-001 as delivered?' }));
    expect(h.notify).toHaveBeenCalledWith({ title: 'HC-DO-001 counted as delivered', body: 'Sales invoice HC-SI-010 is raised.' });
  });

  it('a "no" at the question decides nothing', async () => {
    h.confirm.mockResolvedValue(false);
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Count as delivered' }));
    await waitFor(() => expect(h.confirm).toHaveBeenCalled());
    expect(h.count).not.toHaveBeenCalled();
  });

  it('a report made after delivery is only marked handled, and cannot be rescheduled', async () => {
    h.list = listOf([problem({ holdsInvoice: false, notDelivered: false, doStatus: 'DELIVERED' })]);
    renderPage();
    expect(screen.getByText('Reported after delivery')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reschedule' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mark handled' }));
    await waitFor(() => expect(h.count).toHaveBeenCalled());
  });

  it('Reschedule cancels the delivery order first, then records the decision', async () => {
    h.rescheduled.mockImplementation((_v: unknown, o: { onSuccess: () => void }) => o.onSuccess());
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }));
    await waitFor(() => expect(h.rescheduled).toHaveBeenCalledWith({ id: 'p1', note: null }, expect.anything()));
    expect(h.cancelDo).toHaveBeenCalledWith('do-1', 'HC-DO-001');
    expect(h.notify).toHaveBeenCalledWith({ title: 'HC-DO-001 rescheduled', body: 'Open HC-SO-001 to make the new delivery order.' });
  });

  it('a delivery order that stays (the cancel was not confirmed) is not rescheduled', async () => {
    h.cancelDo.mockResolvedValue(false);
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }));
    await waitFor(() => expect(h.cancelDo).toHaveBeenCalled());
    expect(h.rescheduled).not.toHaveBeenCalled();
  });

  it('a delivery order already cancelled is rescheduled without cancelling again', async () => {
    h.list = listOf([problem({ doStatus: 'CANCELLED' })]);
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }));
    await waitFor(() => expect(h.rescheduled).toHaveBeenCalled());
    expect(h.cancelDo).not.toHaveBeenCalled();
  });

  it('Open service case opens the form of that report and decides nothing; Cancel closes it', () => {
    h.list = listOf([problem(), problem({ id: 'p2', doNumber: 'HC-DO-002' })]);
    renderPage();
    expect(screen.queryByTestId('case-form')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Open service case' })[1]!);
    expect(screen.getByTestId('case-form').textContent).toContain('p2');
    expect(h.count).not.toHaveBeenCalled();
    expect(h.rescheduled).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('case-form')).toBeNull();
  });

  it('the form stays while the list re-reads itself, even when the report left the list', () => {
    const { listReadsAgain } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Open service case' }));
    h.list = listOf([]);
    listReadsAgain();
    expect(screen.getByText('Nothing to decide.')).toBeTruthy();
    expect(screen.getByTestId('case-form').textContent).toContain('p1');
  });

  it('a report waiting for its case shows the case and offers no second one', () => {
    h.list = listOf([problem({ state: 'waiting_case', caseId: 31, caseNo: 'ASSR/2612-001', caseStage: 'In progress' })]);
    renderPage();
    expect(screen.getByRole('link', { name: 'Service case ASSR/2612-001' }).getAttribute('href')).toBe('/assr/31');
    expect(screen.queryByRole('button', { name: 'Open service case' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Count as delivered' })).toBeTruthy();
  });

  it('without the permission the report shows, but nothing can be decided', () => {
    h.list = listOf([problem()], { canSettle: false });
    h.canAny.mockReturnValue(false);
    renderPage();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Deciding needs the Delivery problems permission for your position.')).toBeTruthy();
  });

  it('says when the flow is off and where Finance switches it on, and when there is nothing to decide', () => {
    h.list = listOf([], { flow: { enabled: false, fromDate: null, activeToday: false } });
    renderPage();
    expect(screen.getByText(/The delivery to invoice flow is off/).textContent).toContain('Finance switches it on in Finance, Setup, Delivery to Invoice');
    expect(screen.getByRole('link', { name: 'Delivery to Invoice' }).getAttribute('href')).toBe('/scm/delivery-to-invoice');
    expect(screen.getByText('Nothing to decide.')).toBeTruthy();
  });

  it('links to the Problem reasons, kept on Delivery to Invoice in Finance > Setup', () => {
    h.list = listOf([]);
    renderPage();
    expect(screen.getByRole('link', { name: 'Problem reasons' }).getAttribute('href')).toBe('/scm/delivery-to-invoice');
  });

  describe('deliveries whose day passed with nobody pressing Delivered', () => {
    const unpressed = (id: string, over: Partial<UnpressedDelivery> = {}): UnpressedDelivery => ({
      doId: id, doNumber: `HC-DO-${id}`, soDocNo: `HC-SO-${id}`, customer: 'Lim', status: 'LOADED', dueDay: '2026-12-29', amountSen: 120050,
      driver: 'Driver Ali', lorryPlate: 'AAA1', transporter: 'West Carrier', ownLorry: false, ...over,
    });

    it('lists them by transporter with counts and money, the one with the most first and no transporter last', () => {
      h.list = listOf([], { unpressed: [
        unpressed('1', { transporter: null, driver: null, lorryPlate: null }),
        unpressed('2', { transporter: null, driver: null, lorryPlate: null }),
        unpressed('3', { transporter: null, driver: null, lorryPlate: null }),
        unpressed('4', { ownLorry: true, transporter: null, amountSen: 0 }),
        unpressed('5'), unpressed('6', { amountSen: 10000 }),
      ] });
      renderPage();
      expect(screen.queryByText('Nothing to decide.')).toBeNull();
      expect(screen.getAllByRole('heading').map((x) => x.textContent)).toEqual([
        'Delivery Problems', 'Day passed, not marked delivered (6)RM 4,902.00',
        'West Carrier (2)RM 1,300.50', 'Own lorry (1)RM 0.00', 'No transporter set (3)RM 3,601.50',
      ]);
      const [first, , own, none] = screen.getAllByTestId('unpressed-delivery');
      expect(first!.textContent).toContain('Delivery day 2026/12/29 · Driver Ali · AAA1');
      expect(screen.getByRole('link', { name: 'HC-DO-5' }).getAttribute('href')).toBe('/scm/delivery-orders/5');
      expect(screen.getByRole('link', { name: 'HC-SO-5' }).getAttribute('href')).toBe('/scm/sales-orders/HC-SO-5');
      expect(own!.textContent).toContain('HC-DO-4');
      expect(none!.textContent).toContain('No driver or lorry set');
    });

    it('the button opens the delivery with its day, photos and Problem, as one still on the road', () => {
      h.list = listOf([], { unpressed: [unpressed('5'), unpressed('6')] });
      renderPage();
      fireEvent.click(screen.getAllByRole('button', { name: 'Delivered or Problem' })[1]!);
      expect(screen.getByTestId('pod-upload').textContent).toBe('6 LOADED');
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(screen.queryByTestId('pod-upload')).toBeNull();
    });

    it('somebody who may not change a delivery order sees the list without the button', () => {
      h.access = 'view';
      h.list = listOf([], { unpressed: [unpressed('5')] });
      renderPage();
      expect(screen.getByText('HC-DO-5')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Delivered or Problem' })).toBeNull();
    });
  });

  it('a delivery marked without a photo takes its photos here', () => {
    h.list = listOf([], { noPhoto: [{ doId: 'do-3', doNumber: 'HC-DO-003', soDocNo: 'HC-SO-003', customer: 'Lim', deliveredDay: '2026-12-16' }] });
    renderPage();
    expect(screen.queryByText('Nothing to decide.')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Delivered without a photo (1)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add photos' }));
    expect(screen.getByTestId('pod-upload').textContent).toBe('do-3 DELIVERED');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('pod-upload')).toBeNull();
  });
});
