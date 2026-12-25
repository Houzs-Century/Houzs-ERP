/** What a Delivery Order line and header show beyond their own columns, one rule for paper, desktop and phone. */
export type DoLineFacts = {
  so_po_numbers?: string[] | null;
  so_remark?: string | null;
  notes?: string | null;
  source_pos?: string[] | null;
  source_chains?: unknown[] | null;
  source_adj?: boolean | null;
};

const distinct = (values: Array<string | null | undefined>): string[] =>
  [...new Set(values.map((v) => (v ?? '').trim()).filter(Boolean))];

/** The PO(s) raised for the line's SO line, only while the goods name no source of their own. */
export function orderedPoNumbers(line: DoLineFacts): string[] {
  if (line.source_adj || (line.source_pos?.length ?? 0) > 0 || (line.source_chains?.length ?? 0) > 0) return [];
  return distinct(line.so_po_numbers ?? []);
}

/** The SO line's remark, then the DO line's own note when it says something else. */
export function doLineRemarks(line: DoLineFacts): string[] {
  return distinct([line.so_remark, line.notes]);
}

export function doHeaderRemarks(header: { note?: string | null; notes?: string | null }): string[] {
  return distinct([header.note, header.notes]);
}

/** The screen text under a line: the ordered PO, then the remarks. Null when there is neither. */
export function doLineScreenText(line: DoLineFacts): string | null {
  const pos = orderedPoNumbers(line);
  const lines = [...(pos.length ? [`PO: ${pos.join(', ')}`] : []), ...doLineRemarks(line).map((r) => `Remark: ${r}`)];
  return lines.length ? lines.join('\n') : null;
}
