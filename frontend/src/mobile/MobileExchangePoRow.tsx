import { type Any } from "./assr-case-fields";
import { assrExchangePoText } from "../vendor/scm/lib/assr/case-fields";
import { writeScmHandoff } from "../lib/scmHandoffStorage";

const INK = "var(--hz-dk-ink, #11140f)";
const MUTED = "var(--hz-dk-ink-muted, #767b6e)";

export function MobileExchangePoRow({ c, onRaise }: { c: Any; onRaise?: () => void }) {
  const text = assrExchangePoText(c);
  const caseId = Number(c.id);
  const canRaise =
    !!onRaise && Number.isFinite(caseId) && caseId > 0 && !!c.item_code &&
    c.stage !== "completed" && c.stage !== "voided";
  if (!text && !canRaise) return null;
  return (
    <>
      {text && (
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "6px 0", borderTop: "1px solid var(--hz-dk-border-subtle, #f4f5f2)" }}>
          <span style={{ fontSize: 11, color: MUTED, flex: "none" }}>Exchange PO</span>
          <span className="money" style={{ fontSize: 12.5, fontWeight: 600, color: INK, textAlign: "right", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{text}</span>
        </div>
      )}
      {canRaise && (
        <button
          onClick={() => {
            writeScmHandoff("exchangePoSeed", {
              assrCaseId: caseId,
              itemCode: String(c.item_code),
              itemName: c.item_name ? String(c.item_name) : undefined,
              itemGroup: c.item_group ? String(c.item_group) : undefined,
            });
            onRaise!();
          }}
          style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, width: "100%", height: 40, marginTop: 8, borderRadius: 10, border: "1px solid var(--hz-c-primary)", background: "var(--hz-c-surface)", color: "var(--hz-c-primary)", fontFamily: "inherit", fontSize: 13, fontWeight: 700, cursor: "pointer" }}
        >
          Raise exchange PO
        </button>
      )}
    </>
  );
}
