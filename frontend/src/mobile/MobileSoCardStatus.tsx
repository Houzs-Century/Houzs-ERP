import type { ReactNode } from "react";
import { fmtSen } from "../lib/scm";
import type { SoCardHeadline, SoCardLine, SoCardPayment, SoCardServiceKind, SoCardTone } from "../vendor/scm/lib/so-card-status";

const TONE: Record<SoCardTone | "blue", { bg: string; fg: string }> = {
  green: { bg: "var(--hz-dk-synced-bg, #e2f0e9)", fg: "var(--hz-dk-synced, #236b46)" },
  amber: { bg: "var(--hz-dk-warning-bg, #f6efd9)", fg: "var(--hz-dk-warning-text, #7a5c22)" },
  red: { bg: "var(--hz-dk-err-bg, #f8eaea)", fg: "var(--hz-dk-err, #b23a3a)" },
  teal: { bg: "var(--hz-dk-primary-soft, #e3efed)", fg: "var(--hz-dk-primary, #16695f)" },
  grey: { bg: "var(--hz-dk-surface-2, #eef0ec)", fg: "var(--hz-dk-ink-secondary, #5a5f53)" },
  blue: { bg: "var(--hz-dk-learning-soft, #e3ecf7)", fg: "var(--hz-dk-learning, #2a5a9a)" },
};

const MESSAGE_ICON: Record<SoCardTone, ReactNode> = {
  red: <><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></>,
  amber: <><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></>,
  green: <><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" /></>,
  grey: <><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></>,
  teal: <><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></>,
};

/** The one-sentence status strip of the SO card, with the delivery order number on the right. */
export function SoCardHeadlineStrip({ headline }: { headline: SoCardHeadline }) {
  const { bg, fg } = TONE[headline.tone];
  return (
    <div data-testid="so-card-headline" style={{ display: "flex", alignItems: "center", gap: 7, marginTop: 9, fontSize: 12, fontWeight: 700, padding: "7px 11px", borderRadius: 10, background: bg, color: fg }}>
      <span aria-hidden style={{ width: 7, height: 7, borderRadius: "50%", background: fg, flex: "none" }} />
      <span style={{ flex: 1, minWidth: 0 }}>{headline.text}</span>
      {headline.doNumber && <span className="money" style={{ fontSize: 10, fontWeight: 600, flex: "none" }}>{headline.doNumber}</span>}
    </div>
  );
}

/** The customer-message line: colour bar, status icon, the word CUSTOMER and the status. */
export function SoCardCustomerLine({ message }: { message: SoCardLine }) {
  const { fg } = TONE[message.tone];
  return (
    <div data-testid="so-card-customer" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, borderLeft: `3px solid ${fg}`, paddingLeft: 8 }}>
      <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={fg} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ flex: "none" }}>{MESSAGE_ICON[message.tone]}</svg>
      <div style={{ minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 9, fontWeight: 700, letterSpacing: ".08em", color: "var(--hz-dk-ink-muted, #666b5f)" }}>CUSTOMER</span>
        <span style={{ display: "block", fontSize: 12, fontWeight: 600, color: "var(--hz-dk-ink, #2b2e27)", marginTop: 1 }}>{message.text}</span>
      </div>
    </div>
  );
}

/** The kinds of service on a service-only order. */
export function SoCardServiceChips({ kinds }: { kinds: SoCardServiceKind[] }) {
  return (
    <div data-testid="so-card-service" style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 9 }}>
      {kinds.map((k) => (
        <span key={k} style={{ display: "inline-flex", alignItems: "center", fontSize: 10.5, fontWeight: 700, padding: "4px 10px", borderRadius: 20, background: TONE.blue.bg, color: TONE.blue.fg, whiteSpace: "nowrap" }}>{k}</span>
      ))}
    </div>
  );
}

/** The Delivery Planning tag under the status strip. */
export function SoCardPlanningChip({ label }: { label: string }) {
  return (
    <div data-testid="so-card-planning" style={{ display: "flex", marginTop: 8 }}>
      <span style={{ display: "inline-flex", alignItems: "center", fontSize: 10.5, fontWeight: 700, padding: "4px 10px", borderRadius: 20, background: TONE.amber.bg, color: TONE.amber.fg, whiteSpace: "nowrap" }}>{label}</span>
    </div>
  );
}

/** Payment under the total: Unpaid or Paid on the right, a bar with its caption only when partly paid. */
export function SoCardPaymentRow({ payment }: { payment: SoCardPayment }) {
  if (payment.kind === "partial") {
    return (
      <div data-testid="so-card-payment" style={{ marginTop: 9 }}>
        <div style={{ width: "100%", height: 5, borderRadius: 3, background: "var(--hz-dk-border-strong, #c5cabf)", overflow: "hidden" }}>
          <div style={{ width: `${payment.ratio * 100}%`, height: 5, borderRadius: 3, background: "#c9a548" }} />
        </div>
        <span style={{ display: "block", marginTop: 5, fontSize: 10, fontWeight: 700, lineHeight: "12px", color: TONE.amber.fg, whiteSpace: "nowrap" }}>{fmtSen(payment.paidSen)} of {fmtSen(payment.totalSen)} paid</span>
      </div>
    );
  }
  const paid = payment.kind === "paid";
  return (
    <div data-testid="so-card-payment" style={{ marginTop: 9, textAlign: "right", fontSize: 10, fontWeight: 700, lineHeight: "12px", color: paid ? TONE.green.fg : TONE.red.fg }}>{paid ? "Paid" : "Unpaid"}</div>
  );
}

/** Colours of the SERVICE pill on a service-only order: green once every service is done, grey before. */
export function soCardServicePillStyle(allDone: boolean): { background: string; color: string } {
  const t = allDone ? TONE.green : TONE.grey;
  return { background: t.bg, color: t.fg };
}
