// ----------------------------------------------------------------------------
// SoldByOtherCompany — a Merchant Recon line that is another company's sale.
//
// Owner 2026-11-17: 2990's AEON instalment sales are swiped on Houzs's AEON
// terminal, so on Houzs's report they have no Houzs sale behind them —
// 「houzs 那边的报表要确定这些和refund给2990 contra 掉」. The button books the line
// onto the account kept for that company (350-0070 for 2990): its gross, less
// the acquirer's fee and the line's share of the statement charge, is what is
// owed to them, and the voucher paying them back clears it. Undo is the line's
// ordinary Undo.
//
// Owner 2026-12-21, on two DuitNow QR lines that are another company's money:
// 「有没有办法我在这个merchant recon 界面按就好？」. A QR line is booked the same way,
// all of it, from the bank it is already in; the company may be one with no books
// here (`RelatedParty`); and a line no sale here answers asks it on the list.
// ----------------------------------------------------------------------------

import { useState } from 'react';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { useOtherCompanies, useSoldBy, type SettlementRow, type SoldByOwner, type SoldByResult } from './settlement-queries';
import { bankFollowsText } from './bank-follows';
import { isQrLine } from './merchantReconExport';
import { btn, danger, fmt, good, refusalText } from './settlement-ui';

/** 「2990 的单」 — the owner's own words for such a line. */
export const soldByWords = (code: string): string => `${code}'s order`;

/** Whether a line can still be booked as another company's sale: an open sale
    that holds no sale of this company. */
export const canBeSoldBy = (row: SettlementRow): boolean =>
  !row.confirmed_at && row.bucket !== 'IGNORED' && row.linked.length === 0 && row.gross_sen > 0;

/** Whether a line IS booked as another company's: one with books here, or one kept only as an account. */
export const isSoldByOther = (row: SettlementRow): boolean => row.sold_by_company_id != null || row.sold_by_account_code != null;

type Choice = { to: SoldByOwner; label: string; name: string; accountCode: string; accountName: string | null };

const useChoices = (): { withBooks: Choice[]; accountOnly: Choice[] } => {
  const { data } = useOtherCompanies();
  return {
    withBooks: (data?.companies ?? []).filter((co) => co.usable)
      .map((co) => ({ to: { companyId: co.companyId }, label: co.code, name: co.name, accountCode: co.accountCode, accountName: co.accountName })),
    accountOnly: (data?.others ?? [])
      .map((p) => ({ to: { accountCode: p.accountCode }, label: p.name, name: p.name, accountCode: p.accountCode, accountName: p.accountName })),
  };
};

const boxStyle = { fontSize: 'var(--fs-13)', padding: '4px 8px', border: '1px solid var(--c-line, rgba(34,31,32,0.25))', borderRadius: 'var(--radius-sm)' } as const;

const ANOTHER = "Another company's";
const ANOTHER_HINT = 'Paid on this terminal for another company: say whose it is';

/** Inside a report: one button per company with books here, one for every other, and the question each asks. */
export const SoldByButtons = ({ row, onBooked }: { row: SettlementRow; onBooked: (said: string) => void }) => {
  const { withBooks, accountOnly } = useChoices();
  const [asking, setAsking] = useState<{ accountCode: string } | 'account only' | null>(null);
  if (!canBeSoldBy(row)) return null;
  const askedCode = asking === 'account only' ? null : asking?.accountCode ?? null;
  const choices = asking === 'account only' ? accountOnly : withBooks.filter((co) => co.accountCode === askedCode);
  return (
    <>
      {withBooks.map((co) => (
        <button key={co.accountCode} type="button" style={btn()} aria-expanded={askedCode === co.accountCode}
          title={`This sale is ${co.name}'s, paid on this terminal: book it as owed to ${co.name} on ${co.accountCode}`}
          onClick={() => setAsking(askedCode === co.accountCode ? null : { accountCode: co.accountCode })}>
          {soldByWords(co.label)}
        </button>
      ))}
      {accountOnly.length > 0 && (
        <button type="button" style={btn()} aria-expanded={asking === 'account only'} title={ANOTHER_HINT}
          onClick={() => setAsking(asking === 'account only' ? null : 'account only')}>
          {ANOTHER}
        </button>
      )}
      {choices.length > 0 && <SoldByQuestion key={askedCode} row={row} choices={choices} onBooked={onBooked} onCancel={() => setAsking(null)} />}
    </>
  );
};

/** On the list: one button, on a line no sale here answers. The list opens `SoldByAnyone` under the line. */
export const SoldByAsk = ({ row, open, onToggle }: { row: SettlementRow; open: boolean; onToggle: () => void }) => {
  const { withBooks, accountOnly } = useChoices();
  if (!canBeSoldBy(row) || withBooks.length + accountOnly.length === 0) return null;
  return (
    <button type="button" style={{ ...btn(), marginLeft: 8, whiteSpace: 'nowrap' }} aria-expanded={open} title={ANOTHER_HINT} onClick={onToggle}>
      {ANOTHER}
    </button>
  );
};

/** The list's question: any company, from one box. */
export const SoldByAnyone = ({ row, onBooked, onCancel }: { row: SettlementRow; onBooked: (said: string) => void; onCancel: () => void }) => {
  const { withBooks, accountOnly } = useChoices();
  return <SoldByQuestion row={row} choices={[...withBooks, ...accountOnly]} onBooked={onBooked} onCancel={onCancel} />;
};

const SoldByQuestion = ({ row, choices, onBooked, onCancel }: {
  row: SettlementRow; choices: Choice[]; onBooked: (said: string) => void; onCancel: () => void;
}) => {
  const sold = useSoldBy();
  const [code, setCode] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const company = choices.length === 1 ? choices[0] : choices.find((c) => c.accountCode === code);
  const press = (to: SoldByOwner) => {
    setError(null);
    sold.mutate({ rowId: row.id, to, note: note.trim() || null }, {
      onSuccess: (r) => onBooked(soldByDoneText(row, r)),
      onError: (e) => setError(refusalText(e, 'The line was not booked.')),
    });
  };
  const cancel = <button type="button" style={btn()} onClick={onCancel}>Cancel</button>;
  return (
    <div style={{ flexBasis: '100%' }} className="space-y-1" data-testid="sold-by-confirm">
      {choices.length > 1 && (
        <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap', fontSize: 'var(--fs-13)' }}>
          Whose {fmt(row.gross_sen)} is this?
          <select aria-label="Whose money is this?" value={code} onChange={(e) => { setCode(e.target.value); setError(null); }} style={boxStyle}>
            <option value="">Choose the company…</option>
            {choices.map((c) => <option key={c.accountCode} value={c.accountCode}>{c.name} · {c.accountCode}</option>)}
          </select>
          {!company && cancel}
        </div>
      )}
      {company && (
        <>
          <div style={{ fontSize: 'var(--fs-13)' }}><WhatItBooks row={row} company={company} /></div>
          <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
            <input type="text" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)}
              placeholder="Its order number, if you have it" aria-label={soldByWords(company.label)}
              style={{ ...boxStyle, minWidth: 260 }} />
            <button type="button" style={btn(true, sold.isPending)} disabled={sold.isPending} onClick={() => press(company.to)}>
              {sold.isPending ? 'Booking…' : `Book as ${soldByWords(company.label)}`}
            </button>
            {cancel}
          </div>
        </>
      )}
      {error && <div role="alert" style={{ fontSize: 'var(--fs-13)', color: danger }}>{error}</div>}
    </div>
  );
};

const WhatItBooks = ({ row, company }: { row: SettlementRow; company: Choice }) => {
  const account = <><b>{company.accountCode}</b>{company.accountName ? ` ${company.accountName}` : ''}, owed to them until a voucher pays it back.</>;
  if (isQrLine(row)) {
    return (
      <>
        Book this QR as <b>{company.name}</b>&rsquo;s sale? Its {fmt(row.gross_sen)} is in this company&rsquo;s bank already, so all
        of it goes to {account}
      </>
    );
  }
  const share = row.charge_share_sen ?? 0;
  return (
    <>
      Book this line as <b>{company.name}</b>&rsquo;s sale? Its {fmt(row.gross_sen)}, less the {fmt(row.fee_sen)} fee and its
      {share !== 0 ? ` ${fmt(Math.abs(share))}` : ''} share of the report&rsquo;s statement charge, goes to {account}
    </>
  );
};

const soldByDoneText = (row: SettlementRow, r: SoldByResult): string => [
  `Booked ${r.jeNo}: ${fmt(r.owedSen)} owed to ${r.soldBy} on ${r.accountCode}.`,
  r.entryDate === row.txn_date ? null : `Dated ${fmtDate(r.entryDate)}, because this bank is closed for ${row.txn_date.slice(0, 7)}.`,
  bankFollowsText(r.bank),
].filter(Boolean).join(' ');

/** What a booking did, said by the screen that holds the list: the line itself has left it by then. */
export const SoldByDone = ({ text }: { text: string }) => (
  <div role="status" style={{ fontSize: 'var(--fs-13)', color: good }}>{text}</div>
);

/** The order typed when the line was booked ("Sold by 2990: 2990-SO-2611-017" → the order), or null. */
export const soldByNoteOf = (notes: string | null): string | null => /^Sold by [^:]+: (.+)$/.exec(notes ?? '')?.[1] ?? null;

/** What a line booked as another company's sale shows where a sale would be. A company no longer offered keeps the name it was booked under. */
export const SoldByTag = ({ row }: { row: SettlementRow }) => {
  const { data } = useOtherCompanies();
  const co = data?.companies.find((c) => c.companyId === row.sold_by_company_id);
  const party = data?.others?.find((p) => p.accountCode === row.sold_by_account_code);
  const known = co ?? party;
  const label = co?.code ?? party?.name ?? /^Sold by ([^:]+)/.exec(row.notes ?? '')?.[1] ?? String(row.sold_by_company_id ?? row.sold_by_account_code);
  return <span title={known ? `${known.name}'s sale, owed to it on ${known.accountCode}` : undefined}>{soldByWords(label)}</span>;
};
