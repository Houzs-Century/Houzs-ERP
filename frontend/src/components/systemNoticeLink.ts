
import type { NoticeApproval } from './useAnnouncementBanner';

export type SystemNoticeLink = { to: string; companyId: number | null };

const APPROVAL_PAGE: Partial<Record<NoticeApproval['kind'], string>> = {
  so: '/scm/amendments/',
  po: '/scm/po-amendments/',
  cancel: '/scm/cancel-requests?request=',
  backdate: '/scm/payment-backdate-requests?request=',
  product: '/scm/product-requests?request=',
};

/** The page of the document an approval notice asks about, or its row in the list where it has no page. Null for the kinds whose source already says it. */
export function approvalLink(a: NoticeApproval | null | undefined): SystemNoticeLink | null {
  const page = a && APPROVAL_PAGE[a.kind];
  if (!page || !a.docId) return null;
  const decided = a.state !== 'waiting' && (a.kind === 'cancel' || a.kind === 'backdate') ? '&scope=all' : '';
  return { to: `${page}${encodeURIComponent(a.docId)}${decided}`, companyId: a.companyId };
}

/** Where a machine notice opens: a voucher approval reminder (`pv_approval:<company>:<id>`, or `pv_approval:<company>::<id>,<id>` for several) the voucher or the checked ones; a trade finance repayment reminder (`tf_due:<company>`) a new payment voucher; the morning brief (`ai_brief`) the AI Connector page with the brief open; a leave, make-up punch or overtime notice that request. */
export function systemNoticeLink(source: string | null | undefined): SystemNoticeLink | null {
  const [tag, company = '', id = ''] = String(source ?? '').split(':');
  const companyId = /^\d{1,9}$/.test(company) ? Number(company) : null;
  if (tag === 'ai_brief') return { to: '/ai-connector?brief=1', companyId: null };
  if (tag === 'hr_request') return hrRequestLink(source);
  if (tag === 'tf_due') return { to: '/scm/payment-vouchers/new', companyId };
  if (tag !== 'pv_approval') return null;
  if (id && !/^[\w-]{1,64}$/.test(id)) return null;
  return { to: id ? `/scm/payment-vouchers/${id}` : '/scm/payment-vouchers?status=CHECKED', companyId };
}

export type HrRequestNotice = { kind: 'leave' | 'punch' | 'ot'; side: 'do' | 'mine'; id: number; month: string; companyId: number };

/** `hr_request:<company>:<kind>:<do|mine>:<request id>:<YYYY-MM>`: `do` is for who decides it, `mine` the answer to who filed it. */
export function hrRequestNotice(source: string | null | undefined): HrRequestNotice | null {
  const m = /^hr_request:(\d{1,9}):(leave|punch|ot):(do|mine):(\d{1,12}):(\d{4}-\d{2})$/.exec(String(source ?? ''));
  if (!m) return null;
  return { companyId: Number(m[1]), kind: m[2] as HrRequestNotice['kind'], side: m[3] as HrRequestNotice['side'], id: Number(m[4]), month: m[5] };
}

const HR_TAB = { leave: 'leave', punch: 'punch-fix', ot: 'ot-requests' } as const;

function hrRequestLink(source: string | null | undefined): SystemNoticeLink | null {
  const r = hrRequestNotice(source);
  if (!r) return null;
  const to = r.side === 'mine'
    ? `/my-requests?kind=${r.kind}&request=${r.id}`
    : `/hr/employees?tab=${HR_TAB[r.kind]}${r.kind === 'ot' ? `&period=${r.month}` : ''}&request=${r.id}`;
  return { to, companyId: r.companyId };
}

/** True when the link belongs to a company other than the one this tab works in. */
export const opensElsewhere = (link: SystemNoticeLink, activeCompanyId: number | null): boolean =>
  link.companyId != null && activeCompanyId != null && link.companyId !== activeCompanyId;

/** The address that opens it in a new window on its own company. */
export const inItsCompany = (link: SystemNoticeLink): string =>
  `${link.to}${link.to.includes('?') ? '&' : '?'}company=${link.companyId ?? ''}`;
