
import type { MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { markWorkspaceOpenIntent } from '../../../lib/workspaceTabs';
import css from './FinanceDocLink.module.css';

/** The Money out documents a page links to: a payment voucher, an AP bill, a
    purchase invoice. */
export type FinanceDocKind = 'PV' | 'API' | 'PI';

/** Where a Money out document opens — one home: a voucher, a purchase invoice
    and (since batch 4 step 6) an AP bill each on its own page. */
export const financeDocHref = (kind: FinanceDocKind, id: string): string => {
  switch (kind) {
    case 'PV': return `/scm/payment-vouchers/${encodeURIComponent(id)}`;
    case 'PI': return `/scm/purchase-invoices/${encodeURIComponent(id)}`;
    default: return `/scm/ap-invoices/${encodeURIComponent(id)}`;
  }
};

const isPlainClick = (e: MouseEvent): boolean => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** `onOpen`: what the page notes before a plain click leaves it (its scroll, its
    ticks), so the document's Back lands on the page as it was. */
export function FinanceDocLink({ to, children, className, onOpen }: { to: string; children: string; className?: string; onOpen?: () => void }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    e.stopPropagation();
    if (isPlainClick(e)) {
      onOpen?.();
      markWorkspaceOpenIntent(true);
    }
  };
  return (
    <Link to={to} className={className ? `${css.docLink} ${className}` : css.docLink} title={`Open ${children} in a new tab`}
      onClick={onClick} onDoubleClick={(e) => e.stopPropagation()}>
      {children}
    </Link>
  );
}

/** A document number on a page that shows the document beside it first (Order costs, owner 2026-12-17:
    「点的时候会出现旁边的side bar 先」): a plain click previews it, a ctrl / cmd / shift click still opens its page. */
export function FinanceDocPreviewLink({ to, children, onPreview }: { to: string; children: string; onPreview: () => void }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    e.stopPropagation();
    if (!isPlainClick(e)) return;
    e.preventDefault();
    onPreview();
  };
  return (
    <Link to={to} className={css.docLink} title={`Show ${children} beside this page`} onClick={onClick}>
      {children}
    </Link>
  );
}
