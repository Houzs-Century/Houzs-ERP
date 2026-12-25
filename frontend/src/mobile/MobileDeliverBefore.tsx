import type { CSSProperties } from "react";
import { DELIVER_BEFORE_LABEL, DELIVER_BEFORE_LATE_TITLE, poLineDeliverBeforeLate, type PoHeaderDates, type PoLineDates } from "../vendor/scm/lib/deliver-before";

/** A Deliver Before date on a phone page, in the mobile red when `late`. Display only. */
export function MobileDeliverBefore({ text, late, style }: { text: string; late: boolean; style: CSSProperties | null }) {
  return (
    <span
      className="money"
      style={{ ...(style ?? {}), ...(late ? { color: "var(--red)", fontWeight: 700 } : {}) }}
      title={late ? DELIVER_BEFORE_LATE_TITLE : undefined}
      data-deliver-before-late={late ? "true" : undefined}
    >
      {text}
    </span>
  );
}

const lineRowStyle: CSSProperties = { flexBasis: "100%", display: "flex", alignItems: "center", gap: 6, marginTop: 4, fontSize: 11 };
const lineEyebrowStyle: CSSProperties = { fontSize: 9.5, fontWeight: 700, letterSpacing: ".3px", textTransform: "uppercase", color: "var(--hz-c-ink-soft)" };

/** The Deliver Before of the SO behind one PO line, under that line on the phone
 *  PO page. Nothing when the line has no SO or its SO has no Deliver Before. */
export function MobilePoLineDeliverBefore({ line, header, format }: { line: PoLineDates; header: PoHeaderDates; format: (d: string) => string }) {
  if (!line.so_deliver_by_date) return null;
  return (
    <div style={lineRowStyle}>
      <span style={lineEyebrowStyle}>{DELIVER_BEFORE_LABEL}</span>
      <MobileDeliverBefore text={format(line.so_deliver_by_date)} late={poLineDeliverBeforeLate(line, header)} style={{ fontWeight: 600 }} />
    </div>
  );
}
