// Merchant Recon's 「2990 的单」 (owner 2026-11-17: 2990's AEON swipes on Houzs's
// terminal, 「houzs 那边的报表要确定这些和refund给2990 contra 掉」): offered on an open
// line, it asks before booking, says where the money goes, and shows what was
// booked or why not. A DuitNow QR line, and a company with no books here, too
// (owner 2026-12-21).

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi, beforeEach } from 'vitest';
import type { RelatedParty, SettlementRow, SoldByResult } from './settlement-queries';

const sold: { mutate: ReturnType<typeof vi.fn>; isPending: boolean } = { mutate: vi.fn(), isPending: false };
const PARTIES: RelatedParty[] = [
  { name: 'FIRST PARTY SDN BHD', accountCode: '350-0010', accountName: 'LOAN TO RELATED PARTY - FIRST PARTY SDN BHD' },
  { name: 'SECOND PARTY SDN. BHD.', accountCode: '350-0040', accountName: 'LOAN TO RELATED PARTY - SECOND PARTY SDN. BHD.' },
];
let others: RelatedParty[] | undefined;

vi.mock('./settlement-queries', () => ({
  useOtherCompanies: () => ({
    data: { others, companies: [
      { companyId: 2, code: '2990', name: "2990's Home", accountCode: '350-0070', accountName: 'LOAN TO RELATED PARTY - 2990 HOME SDN BHD', usable: true },
      { companyId: 3, code: 'CONTS', name: 'The Conts', accountCode: '350-0099', accountName: null, usable: false },
    ] },
  }),
  useSoldBy: () => sold,
}));

import { SoldByAnyone, SoldByAsk, SoldByButtons, SoldByTag } from './SoldByOtherCompany';

const R21077: SettlementRow = {
  id: 11, line_no: 1, txn_date: '2026-10-30', ref: 'R21077', gross_sen: 399000, fee_sen: 4788, net_sen: 394212,
  bucket: 'NEEDS_CONFIRM', match_reason: null, confirmed_at: null, posted_je_no: null, notes: null,
  linked: [], candidates: [], comboHints: [], clue: null, channel: null, sold_by_company_id: null, sold_by_account_code: null,
};
const QR: SettlementRow = { ...R21077, id: 12, txn_date: '2026-10-31', ref: null, gross_sen: 120000, fee_sen: 0, net_sen: 120000, bucket: 'UNMATCHED', channel: 'QR' };
const BOOKED: SoldByResult = {
  ok: true, status: 'confirmed', jeNo: 'JE-2610-3001', owedSen: 383519, chargeShareSen: 10693, accountCode: '350-0070', soldBy: '2990', entryDate: '2026-10-30',
};
const booksAs = (r: SoldByResult) => { sold.mutate = vi.fn((_vars, opts: { onSuccess: (x: SoldByResult) => void }) => opts.onSuccess(r)); };

beforeEach(() => {
  sold.mutate = vi.fn();
  sold.isPending = false;
  others = undefined;
});

describe('「2990 的单」 on a Merchant Recon line', () => {
  test('is offered on an open line, card or QR, for each company with an account that can take it', () => {
    const { rerender } = render(<SoldByButtons row={R21077} onBooked={vi.fn()} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(["2990's order"]);
    rerender(<SoldByButtons row={QR} onBooked={vi.fn()} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(["2990's order"]);
  });

  test('is not offered on a confirmed line, a set-aside line, a refund or a line holding this company\'s sale', () => {
    const { container, rerender } = render(<SoldByButtons row={{ ...R21077, confirmed_at: '2026-11-17T10:00:00Z' }} onBooked={vi.fn()} />);
    expect(container.textContent).toBe('');
    rerender(<SoldByButtons row={{ ...QR, bucket: 'IGNORED' }} onBooked={vi.fn()} />);
    expect(container.textContent).toBe('');
    rerender(<SoldByButtons row={{ ...QR, gross_sen: -120000 }} onBooked={vi.fn()} />);
    expect(container.textContent).toBe('');
    rerender(<SoldByButtons row={{ ...R21077, linked: [{ settlement_row_id: 11, payment_source: 'SOPAY', payment_id: 'p1', doc_no: 'HC-SO-2610-340', amount_sen: 399000 }] }} onBooked={vi.fn()} />);
    expect(container.textContent).toBe('');
  });

  test('asks first, saying where the money goes, then books with the order typed', () => {
    render(<SoldByButtons row={R21077} onBooked={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: "2990's order" }));
    const ask = screen.getByTestId('sold-by-confirm');
    expect(ask.textContent).toContain("Book this line as 2990's Home’s sale?");
    expect(ask.textContent).toContain('less the RM 47.88 fee');
    expect(ask.textContent).toContain('350-0070 LOAN TO RELATED PARTY - 2990 HOME SDN BHD');
    fireEvent.change(screen.getByLabelText("2990's order"), { target: { value: ' 2990-SO-2611-017 ' } });
    fireEvent.click(screen.getByRole('button', { name: "Book as 2990's order" }));
    expect(sold.mutate).toHaveBeenCalledWith({ rowId: 11, to: { companyId: 2 }, note: '2990-SO-2611-017' }, expect.anything());
  });

  test('hands what was booked to the screen that holds the line', () => {
    const said = vi.fn();
    booksAs(BOOKED);
    render(<SoldByButtons row={R21077} onBooked={said} />);
    fireEvent.click(screen.getByRole('button', { name: "2990's order" }));
    fireEvent.click(screen.getByRole('button', { name: "Book as 2990's order" }));
    expect(said).toHaveBeenCalledWith('Booked JE-2610-3001: RM 3,835.19 owed to 2990 on 350-0070.');
  });

  test('shows the server\'s refusal in its own words', () => {
    const said = vi.fn();
    sold.mutate = vi.fn((_vars, opts: { onError: (e: unknown) => void }) => opts.onError({ body: JSON.stringify({ error: 'linked', message: 'This line is matched to one of this company\'s own sales.' }) }));
    render(<SoldByButtons row={R21077} onBooked={said} />);
    fireEvent.click(screen.getByRole('button', { name: "2990's order" }));
    fireEvent.click(screen.getByRole('button', { name: "Book as 2990's order" }));
    expect(screen.getByRole('alert').textContent).toBe('This line is matched to one of this company\'s own sales.');
    expect(said).not.toHaveBeenCalled();
  });

  test('a booked line says whose sale it is, by the company or by the account kept for it', () => {
    others = PARTIES;
    const { rerender } = render(<SoldByTag row={{ ...R21077, sold_by_company_id: 2 }} />);
    expect(screen.getByText("2990's order").getAttribute('title')).toBe("2990's Home's sale, owed to it on 350-0070");
    rerender(<SoldByTag row={{ ...QR, sold_by_account_code: '350-0010', notes: 'Sold by FIRST PARTY SDN BHD' }} />);
    expect(screen.getByText("FIRST PARTY SDN BHD's order").getAttribute('title')).toBe("FIRST PARTY SDN BHD's sale, owed to it on 350-0010");
    rerender(<SoldByTag row={{ ...QR, sold_by_account_code: '350-0030', notes: 'Sold by THIRD PARTY: C-17' }} />);
    expect(screen.getByText("THIRD PARTY's order")).toBeTruthy();
  });
});

describe('a company with no books here', () => {
  test('inside a report it is one more button, asking which', () => {
    others = PARTIES;
    render(<SoldByButtons row={QR} onBooked={vi.fn()} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(["2990's order", "Another company's"]);
    fireEvent.click(screen.getByRole('button', { name: "Another company's" }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose the company…', 'FIRST PARTY SDN BHD · 350-0010', 'SECOND PARTY SDN. BHD. · 350-0040']);
    expect(screen.queryByRole('button', { name: /^Book as/ })).toBeNull();
  });

  test('a QR goes whole, from the bank it is in, to the company chosen', () => {
    others = PARTIES;
    render(<SoldByAnyone row={QR} onBooked={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Whose money is this?'), { target: { value: '350-0010' } });
    const ask = screen.getByTestId('sold-by-confirm').textContent;
    expect(ask).toContain('Book this QR as FIRST PARTY SDN BHD’s sale? Its RM 1,200.00 is in this company’s bank already');
    expect(ask).toContain('so all of it goes to 350-0010 LOAN TO RELATED PARTY - FIRST PARTY SDN BHD, owed to them until a voucher pays it back.');
    expect(ask).not.toContain('statement charge');
    fireEvent.click(screen.getByRole('button', { name: "Book as FIRST PARTY SDN BHD's order" }));
    expect(sold.mutate).toHaveBeenCalledWith({ rowId: 12, to: { accountCode: '350-0010' }, note: null }, expect.anything());
  });

  test('says the day it was booked on when the QR\'s own month is closed, and what the bank side did', () => {
    const said = vi.fn();
    others = PARTIES;
    booksAs({ ...BOOKED, jeNo: 'JE-2611-0001', owedSen: 120000, soldBy: 'FIRST PARTY SDN BHD', accountCode: '350-0010', entryDate: '2026-11-01', bank: { matched: 1, jeNos: ['JE-2611-0001'], left: [] } });
    render(<SoldByAnyone row={QR} onBooked={said} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Whose money is this?'), { target: { value: '350-0010' } });
    fireEvent.click(screen.getByRole('button', { name: "Book as FIRST PARTY SDN BHD's order" }));
    expect(said).toHaveBeenCalledWith('Booked JE-2611-0001: RM 1,200.00 owed to FIRST PARTY SDN BHD on 350-0010.'
      + ' Dated 2026/11/01, because this bank is closed for 2026-10. The bank\'s credit for it matched itself (JE-2611-0001).');
  });
});

describe('on the list', () => {
  test('one button asks for every company; the question lists those with books here first', () => {
    others = PARTIES;
    const toggle = vi.fn();
    render(<><SoldByAsk row={QR} open={false} onToggle={toggle} /><SoldByAnyone row={QR} onBooked={vi.fn()} onCancel={vi.fn()} /></>);
    fireEvent.click(screen.getByRole('button', { name: "Another company's" }));
    expect(toggle).toHaveBeenCalled();
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Choose the company…', "2990's Home · 350-0070", 'FIRST PARTY SDN BHD · 350-0010', 'SECOND PARTY SDN. BHD. · 350-0040',
    ]);
  });

  test('is not there on a line already answered', () => {
    const { container } = render(<SoldByAsk row={{ ...QR, confirmed_at: '2026-11-17T10:00:00Z' }} open={false} onToggle={vi.fn()} />);
    expect(container.textContent).toBe('');
  });
});
