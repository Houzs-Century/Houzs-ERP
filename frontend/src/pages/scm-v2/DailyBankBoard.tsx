
import { Link } from 'react-router-dom';
import { ArrowRight, CalendarClock, Hourglass } from 'lucide-react';
import { fmtDate, fmtSen } from '../../../../shared/src/vendor/shared/format';
import styles from './DailyBank.module.css';
import type { DailyBankBlock, DailyBankBoard, DailyBankMovement, DailyBankPending, DailyBankTfDue } from './accounting-phase1-queries';

const sum = (xs: number[]): number => xs.reduce((n, x) => n + x, 0);

/** The design's bridge: yesterday's balance, the day's in and out, then what can move. */
export function bridgeRows(b: DailyBankBoard): Array<{ key: string; label: string; sen: number; tone: string; strong?: boolean }> {
  return [
    { key: 'yesterday', label: 'Yesterday', sen: sum(b.blocks.map((x) => x.openingSen)), tone: styles.barPlain },
    { key: 'in', label: '+ In today', sen: sum(b.blocks.map((x) => x.inSen)), tone: styles.barIn },
    { key: 'out', label: '− Out today', sen: sum(b.blocks.map((x) => x.outSen)), tone: styles.barOut },
    { key: 'now', label: 'Bank & cash now', sen: b.totalClosingSen, tone: styles.barNow, strong: true },
    { key: 'awaiting', label: '− Awaiting approval', sen: b.pendingApprovalSen, tone: styles.barAwaiting },
    { key: 'move', label: 'Can move today', sen: b.availableSen, tone: styles.barMove, strong: true },
  ];
}

/** On the cash book: the banks it does not carry yet, and why — none of them is in its totals. */
export function notStartedNote(b: DailyBankBoard): string | null {
  if (b.book !== 'cashbook' || b.notStarted.length === 0) return null;
  const names = b.notStarted.map((a) => (a.startDate ? `${a.accountName} (starts ${fmtDate(a.startDate)})` : a.accountName)).join(', ');
  return b.blocks.length === 0
    ? `No bank is on the cash book yet for this day. Set a bank's starting balance in Receipts & starts. Not started: ${names}.`
    : `Not on the cash book yet, so not in these totals: ${names}.`;
}

/** A cash-book bank's tag: the day its cash book starts. */
export const sinceLabel = (start: { date: string }): string => `Cash book since ${fmtDate(start.date)}`;

const lineWho = (m: DailyBankMovement): string => m.party ?? (m.sourceType === 'TYPED' ? m.note : m.docNo);

/** Every voucher checked and awaiting approval: per bank, then those paying from an account the board does not carry. */
export const awaitingVouchers = (b: DailyBankBoard): DailyBankPending[] => [...b.blocks.flatMap((x) => x.pending), ...b.unassignedPending];

/** A trade finance line's tag: overdue, due on the board's day, or how many days are left. */
export function tfDueTag(d: DailyBankTfDue): { label: string; tone: 'overdue' | 'today' | 'upcoming' } {
  if (d.state === 'overdue') return { label: `Overdue ${-d.daysLeft} day${d.daysLeft === -1 ? '' : 's'}`, tone: 'overdue' };
  if (d.state === 'today') return { label: 'Due this day', tone: 'today' };
  return { label: `In ${d.daysLeft} day${d.daysLeft === 1 ? '' : 's'}`, tone: 'upcoming' };
}

const typedSen = (sen: number | null): string => (sen === null ? 'not typed' : fmtSen(sen));

/** A line's three parts, as the bank takes them on the day (owner 2026-12-18: 会有手续费和利息). */
export const tfDueParts = (d: DailyBankTfDue): string =>
  `Principal ${fmtSen(d.amountSen)} · Interest ${typedSen(d.interestSen)} · Fee ${typedSen(d.feeSen)}`;

const tfDueTotal = (b: DailyBankBoard): number => b.tfDueSen ?? (b.tfDues ?? []).reduce((n, d) => n + d.repaySen, 0);

/** The hero's one line on the trade finance still owed: the total and the next due date. */
export function tfDueHeroLine(b: DailyBankBoard): string | null {
  const dues = b.tfDues ?? [];
  if (dues.length === 0) return null;
  const overdue = dues.filter((d) => d.state === 'overdue').length;
  const next = dues.find((d) => d.state !== 'overdue');
  const when = [
    overdue > 0 ? `${overdue} overdue` : null,
    next ? `next due ${fmtDate(next.dueDate)}` : null,
  ].filter((w): w is string => w !== null).join(', ');
  return `${fmtSen(tfDueTotal(b))} of trade finance to repay (${when}). Not taken off any bank until the repayment voucher is made.`;
}

function TfDueCard({ board }: { board: DailyBankBoard }) {
  const dues = board.tfDues ?? [];
  if (dues.length === 0 && !board.tfDuesError) return null;
  const tone = { overdue: styles.tfOverdue, today: styles.tfToday, upcoming: styles.tfUpcoming };
  return (
    <section className={`${styles.listCard} ${styles.listWide}`} aria-label="Trade finance to repay">
      <div className={styles.listTitleRow}>
        <span className={styles.listTitle}>Trade finance to repay</span>
        {dues.length > 0 && <span className={styles.listAmount}>{fmtSen(tfDueTotal(board))}</span>}
      </div>
      {board.tfDuesError && <div className={styles.problem} role="alert">The trade finance list could not be read: {board.tfDuesError}</div>}
      {dues.map((d) => {
        const tag = tfDueTag(d);
        return (
          <div key={d.pvId} className={styles.listRow}>
            <span className={styles.tfWhen}>{fmtDate(d.dueDate)}</span>
            <span className={`${styles.srcTag} ${tone[tag.tone]}`}>{tag.label}</span>
            <span className={styles.listDetail}>
              <b>{d.payee || 'Supplier'}</b> · paid {fmtDate(d.voucherDate)} by <Link to={`/scm/payment-vouchers/${d.pvId}`} className={styles.listLink}>{d.pvNumber}</Link>
              <span className={styles.tfParts}>{tfDueParts(d)}</span>
            </span>
            <span className={styles.listAmount}>{fmtSen(d.repaySen)}</span>
          </div>
        );
      })}
      {dues.length > 0 && <div className={styles.muted}>Shown only, taken off no bank. Each amount is what the bank takes on the day: principal + interest + fee, as typed on the payment. A line leaves once its repayment voucher is made (a payment voucher debiting the principal to the trade finance account).</div>}
    </section>
  );
}

function AccountCard({ block, onOpen }: { block: DailyBankBlock; onOpen: (accountCode: string) => void }) {
  const lines = [
    ...block.receipts.map((m, i) => ({ key: `in:${m.jeNo}:${m.docNo}:${m.sourceDocNo ?? i}`, who: lineWho(m), sen: m.amountSen, dir: 'in' as const })),
    ...block.payouts.map((m, i) => ({ key: `out:${m.jeNo}:${m.docNo}:${m.sourceDocNo ?? i}`, who: lineWho(m), sen: m.amountSen, dir: 'out' as const })),
  ];
  return (
    <button type="button" className={styles.accountCard} title="See every movement of this account" onClick={() => onOpen(block.accountCode)}>
      <div className={styles.accountHead}>
        <span className={styles.accountName}>{block.accountName}</span>
        <span className={styles.accountCode}>{block.accountCode}</span>
      </div>
      {block.start && <span><span className={`${styles.srcTag} ${styles.srcCash}`}>{sinceLabel(block.start)}</span></span>}
      <div className={`${styles.accountClosing} ${block.closingSen < 0 ? styles.negative : ''}`}>{fmtSen(block.closingSen)}</div>
      <div className={styles.accountLines}>
        {lines.length === 0 && <span className={styles.muted}>No movement today</span>}
        {lines.slice(0, 5).map((l) => (
          <span key={l.key} className={styles.accountLine}>
            <span className={styles.lineWho}>{l.who}</span>
            <span className={l.dir === 'in' ? styles.moneyIn : styles.moneyOut}>{l.dir === 'in' ? '+' : '−'}{fmtSen(l.sen).replace(/^RM\s*/, '')}</span>
          </span>
        ))}
        {lines.length > 5 && <span className={styles.muted}>+{lines.length - 5} more</span>}
      </div>
    </button>
  );
}

export function DailyBankBoardView({ board, onOpenAccount, cashbook }: {
  board: DailyBankBoard; onOpenAccount: (accountCode: string) => void;
  cashbook: { onOpenEntries: () => void } | null;
}) {
  const bridge = bridgeRows(board);
  const waiting = notStartedNote(board);
  const top = Math.max(1, ...bridge.map((r) => r.sen));
  const awaiting = awaitingVouchers(board);
  const transit = [...board.transit].sort((a, b) => b.balanceSen - a.balanceSen);
  const tfLine = tfDueHeroLine(board);
  return (
    <div className={styles.board}>
      <div className={styles.boardTop}>
        <section className={styles.hero} aria-label="Can move today">
          <div className={styles.heroLabel}>Can move today</div>
          <div className={`${styles.heroAmount} ${board.availableSen < 0 ? styles.negative : ''}`}>{fmtSen(board.availableSen)}</div>
          <div className={styles.heroChips}>
            <span className={styles.chipBank}>Bank &amp; cash <b>{fmtSen(board.totalClosingSen)}</b></span>
            <span className={styles.chipAwaiting}>− Awaiting approval <b>{fmtSen(board.pendingApprovalSen)}</b></span>
          </div>
          <div className={styles.heroTransit}>
            <Hourglass size={14} />
            <span><b>{fmtSen(board.totalTransitSen)}</b> is on its way from card machines. Not spendable until it lands.</span>
          </div>
          {tfLine && (
            <div className={styles.heroTransit}>
              <CalendarClock size={14} />
              <span>{tfLine}</span>
            </div>
          )}
        </section>

        <section className={styles.bridge} aria-label="How the day got here">
          {bridge.map((r) => (
            <div key={r.key} className={`${styles.bridgeRow} ${r.strong ? styles.bridgeStrong : ''}`}>
              <span className={styles.bridgeLabel}>{r.label}</span>
              <span className={styles.bridgeTrack}><span className={`${styles.bridgeBar} ${r.tone}`} style={{ width: `${Math.max(0, (r.sen / top) * 100)}%` }} /></span>
              <span className={`${styles.bridgeValue} ${r.tone} ${r.sen < 0 ? styles.negative : ''}`}>{fmtSen(r.sen).replace(/^RM\s*/, '')}</span>
            </div>
          ))}
        </section>
      </div>

      {cashbook && waiting && (
        <div className={styles.sourceNote} role="note">
          <span>{waiting}</span>
          <button type="button" className={styles.linkButton} onClick={cashbook.onOpenEntries}>Open Receipts &amp; starts</button>
        </div>
      )}

      <section aria-label="Accounts" className={styles.accountGrid}>
        {board.blocks.map((b) => <AccountCard key={b.accountCode} block={b} onOpen={onOpenAccount} />)}
      </section>

      <div className={styles.boardBottom}>
        <section className={styles.listCard} aria-label="On its way · card machines">
          <div className={styles.listTitle}>On its way · card machines</div>
          {transit.length === 0 && <div className={styles.muted}>No card money on its way.</div>}
          {transit.map((t) => (
            <div key={`${t.acquirerCode}:${t.accountCode}`} className={styles.listRow}>
              <span className={styles.acq}>{t.acquirerCode}</span>
              <span className={styles.listDetail}>{t.accountName}{t.bankAccountCode ? '' : ' · names no bank'}</span>
              <span className={styles.listAmount}>{fmtSen(t.balanceSen)}</span>
            </div>
          ))}
        </section>

        <section className={styles.listCard} aria-label="Awaiting your approval">
          <div className={styles.listTitleRow}>
            <span className={styles.listTitle}>Awaiting your approval</span>
            <Link to="/scm/payment-vouchers?status=CHECKED" className={styles.listLink}>Review vouchers <ArrowRight size={13} /></Link>
          </div>
          {awaiting.length === 0 && <div className={styles.muted}>No voucher is waiting for approval.</div>}
          {awaiting.map((p, i) => (
            <div key={p.id ?? `${p.pvNumber ?? 'pv'}:${i}`} className={styles.listRow}>
              <span className={styles.listDetail}><b>{p.payee ?? 'Payee'}</b>{p.description ? ` · ${p.description}` : ''}{p.pvNumber ? ` · ${p.pvNumber}` : ''}</span>
              <span className={styles.listAmount}>{fmtSen(p.amountSen)}</span>
            </div>
          ))}
        </section>

        <TfDueCard board={board} />
      </div>

      <div className={styles.footnote}>{board.book === 'cashbook'
        ? `Your cash book; the original Daily Bank is unchanged. Drafts are not counted. ${board.note}`
        : `Live from the ledger. Money already paid out is inside the bank figures; drafts are not counted. ${board.note}`}</div>
    </div>
  );
}
