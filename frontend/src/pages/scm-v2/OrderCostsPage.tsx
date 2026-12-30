import { useMemo, useState } from 'react';
import { PageHeader } from '../../components/Layout';
import { OrderCostsTab } from './OrderCosts';
import { ShellContext, type ShellSlots } from './reports/reportParts';
import tokens from './finance/finance-ui.module.css';
import s from './reports/ReportShell.module.css';

/** Order costs at its Procurement address (owner 2026-12-18: 「放去 procurement 那一边…让 procurement 去填」), for
 *  purchasing and the roles ticked Fill order costs; Finance's Reports still opens the same page. */
export const OrderCostsPage = () => {
  const [actionsHost, setActionsHost] = useState<HTMLElement | null>(null);
  const [subtitle, setSubtitle] = useState<string | null>(null);
  const [inPlaceHost, setInPlaceHost] = useState<HTMLElement | null>(null);
  const [inPlace, setInPlace] = useState(false);
  const slots = useMemo<ShellSlots>(() => ({ actionsHost, setSubtitle, inPlaceHost, setInPlace, viewsHost: null }), [actionsHost, inPlaceHost]);
  return (
    <div className={`${tokens.root} ${s.shell} ${s.shellBare}`} data-report="ordercosts">
      <div className={s.main}>
        <PageHeader
          eyebrow="Procurement"
          title="Order costs"
          description={subtitle ?? undefined}
          actions={<div className={`${s.actions} ${inPlace ? s.asideNow : ''}`}><span ref={setActionsHost} className={s.actionsSlot} /></div>}
        />
        <div ref={setInPlaceHost} className={s.inPlace} />
        <div className={inPlace ? s.asideNow : s.inPlace} data-report-body>
          <ShellContext.Provider value={slots}>
            <OrderCostsTab />
          </ShellContext.Provider>
        </div>
      </div>
    </div>
  );
};
