import { doHeaderRemarks, doLineScreenText, type DoLineFacts } from "../../../shared/src/lib/do-line-facts";

/** The ordered PO and remarks under a delivery order line. */
export function DoLineRemarks({ line }: { line: DoLineFacts }) {
  const text = doLineScreenText(line);
  if (!text) return null;
  return <div className="mt-1 whitespace-pre-wrap break-words text-[11px] text-ink-secondary">{text}</div>;
}

/** The delivery order's own note box. */
export function DoHeaderNote({ header }: { header: { note?: string | null; notes?: string | null } | null | undefined }) {
  const text = doHeaderRemarks(header ?? {}).join("\n");
  if (!text) return null;
  return (
    <div className="mt-4 rounded-lg border border-warning-text/25 bg-warning-bg px-4 py-3">
      <div className="font-mono text-[9.5px] font-semibold uppercase tracking-brand text-warning-text">Note</div>
      <p className="mt-1 whitespace-pre-wrap break-words text-[12.5px] text-ink">{text}</p>
    </div>
  );
}
