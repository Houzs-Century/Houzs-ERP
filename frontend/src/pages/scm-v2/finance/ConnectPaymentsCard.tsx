import { useState } from 'react';
import { Link } from 'react-router-dom';
import { HandCoins, Paperclip } from 'lucide-react';
import { fmtSen } from '../../../../../shared/src/vendor/shared/format';
import { dayWords } from '../../../components/PlainSheet';
import { openLoadedTab } from '../../../lib/openLoadedTab';
import { useNotify } from '../../../vendor/scm/components/NotifyDialog';
import { fetchConnectPaymentSlipUrl } from '../../../vendor/scm/lib/slip';
import { ageTag } from './FinanceTodo';
import { useMarkConnectPayment, type ConnectPayment, type ConnectPayments } from './finance-todo-queries';
import todo from './FinanceTodo.module.css';
import styles from './ConnectPaymentsCard.module.css';

const FIRST = 5;
const TAG = { late: todo.tagLate, warn: todo.tagWarn, info: todo.tagInfo, calm: todo.tagCalm };

function PaymentRow({ p, today }: { p: ConnectPayment; today: string }) {
  const mark = useMarkConnectPayment();
  const notify = useNotify();
  const age = ageTag(p.since, today);
  const openSlip = () => {
    openLoadedTab(async () => (await fetchConnectPaymentSlipUrl(p.id)).url, 120_000, null)
      .catch((e: unknown) => notify({ title: 'The slip did not open', body: e instanceof Error ? e.message : 'Please try again.', tone: 'error' }));
  };
  return (
    <li className={styles.row}>
      <div className={styles.top}>
        <span className={styles.order}>{p.orderRef}</span>
        {age && <span className={`${todo.tag} ${TAG[age.tone]}`}>{age.dot && <span className={todo.dot} />}{age.text}</span>}
        <span className={styles.amount}>{fmtSen(p.amountSen)}</span>
      </div>
      <div className={styles.facts}>
        {p.customer && <span>{p.customer}</span>}
        <span>Paid {p.paidOn ? dayWords(p.paidOn) : 'on an unknown date'}</span>
        <span>{p.bankRef ? <>Bank ref <b>{p.bankRef}</b></> : 'No bank reference'}</span>
      </div>
      <p className={styles.why}><b>{p.why}</b> {p.next}</p>
      <div className={styles.buttons}>
        {p.orderNo && (
          <Link to={`/scm/sales-orders/${encodeURIComponent(p.orderNo)}`} className={`${todo.action} ${todo.actionPrimary} ${styles.button}`}>Open order</Link>
        )}
        {p.hasSlip
          ? <button type="button" className={`${todo.action} ${todo.actionSecondary} ${styles.button}`} onClick={openSlip}><Paperclip size={13} />See slip</button>
          : <span className={styles.none}>No slip</span>}
        <button type="button" className={`${todo.action} ${todo.actionSecondary} ${styles.button}`} disabled={mark.isPending}
          onClick={() => mark.mutate({ id: p.id, kind: 'entered' })}>
          Already entered
        </button>
      </div>
    </li>
  );
}

export function ConnectPaymentsCard({ payments, today }: { payments: ConnectPayments; today: string }) {
  const [all, setAll] = useState(false);
  const { rows, elsewhere } = payments;
  if (rows.length === 0 && elsewhere.length === 0) return null;
  const shown = all ? rows : rows.slice(0, FIRST);
  return (
    <div className={todo.card} aria-label="Customer payments from Houzs Connect" role="group">
      <div className={todo.groupHead}>
        <HandCoins size={14} />
        <span className={todo.groupLabel}>Customer payments from Houzs Connect</span>
        <span className={todo.groupCount}>{rows.length}</span>
      </div>
      {rows.length > 0 && (
        <>
          <p className={styles.note}>The ERP could not enter these by itself. Enter each one on its order, then press Already entered. Your name is kept, and Undo is under Done today.</p>
          <ul className={styles.list}>{shown.map((p) => <PaymentRow key={p.id} p={p} today={today} />)}</ul>
          {rows.length > FIRST && (
            <button type="button" className={styles.more} onClick={() => setAll(!all)}>{all ? `Show the oldest ${FIRST} only` : `Show all ${rows.length}`}</button>
          )}
        </>
      )}
      {elsewhere.map((e) => (
        <p key={e.company} className={styles.elsewhere}>{e.count} more in {e.company}. Change company to see {e.count === 1 ? 'it' : 'them'}.</p>
      ))}
    </div>
  );
}
