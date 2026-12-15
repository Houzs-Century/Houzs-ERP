// 2990's Commission export (owner 2026-12-15): Excel, PDF or Print of the period
// on screen — the summary and each salesperson's orders and KPI items, or the
// summary alone. The writers load on the press; the PDF waits for this tab's
// company letterhead, so it never prints under Houzs's name (BUG-111).

import { useState } from 'react';
import { FileDown, FileSpreadsheet, Printer } from 'lucide-react';
import { ensureBrandingForActiveCompany } from '../../hooks/useBranding';
import type { CommissionTabView } from '../../vendor/pos2990/components/opex/CommissionTab';
import { Modal } from '../../vendor/scm/components/Modal';
import { EC_EXPORT_TITLES, type EcFormat } from './EventCommissionExportDialog';
import type { EcPart } from './eventCommissionExport';
import {
  POS2990_HOW_PAID, POS2990_PDF_TITLE, pos2990FileBase, pos2990Meta, pos2990Sections, pos2990Sheets, type Pos2990ExportInput,
} from './pos2990CommissionExport';
import opex from '../../vendor/pos2990/components/opex/Opex.module.css';
import s from './Pos2990CommissionExportDialog.module.css';

const BTN = `${opex.btn} ${s.btn}`;

export async function writePos2990Export(format: EcFormat, input: Pos2990ExportInput): Promise<void> {
  const name = pos2990FileBase(input.view.report, input.part);
  if (format === 'excel') {
    const { downloadEcXlsx } = await import('./eventCommissionXlsx');
    await downloadEcXlsx(pos2990Sheets(input), `${name}.xlsx`);
    return;
  }
  await ensureBrandingForActiveCompany();
  const { generateEcPdf } = await import('./eventCommissionPdf');
  await generateEcPdf(pos2990Sections(input), {
    title: POS2990_PDF_TITLE, meta: pos2990Meta(input), subtitle: POS2990_HOW_PAID,
    fileName: `${name}.pdf`, action: format === 'print' ? 'print' : 'preview',
  });
}

/** The Commission tab's Excel · PDF · Print, for the period it shows. */
export function Pos2990CommissionExport({ view }: { view: CommissionTabView }) {
  const [format, setFormat] = useState<EcFormat | null>(null);
  return (
    <>
      <button type="button" className={BTN} onClick={() => setFormat('excel')}>
        <FileSpreadsheet size={16} strokeWidth={1.75} aria-hidden /> Excel
      </button>
      <button type="button" className={BTN} onClick={() => setFormat('pdf')}>
        <FileDown size={16} strokeWidth={1.75} aria-hidden /> PDF
      </button>
      <button type="button" className={BTN} onClick={() => setFormat('print')}>
        <Printer size={16} strokeWidth={1.75} aria-hidden /> Print
      </button>
      {format && <Pos2990ExportDialog format={format} view={view} onClose={() => setFormat(null)} />}
    </>
  );
}

function Pos2990ExportDialog({ format, view, onClose }: { format: EcFormat; view: CommissionTabView; onClose: () => void }) {
  const [part, setPart] = useState<EcPart>('full');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await writePos2990Export(format, { view, part, exportedAt: new Date() });
      onClose();
    } catch (e) {
      setError(`The file could not be made — ${e instanceof Error ? e.message : 'something went wrong.'}`);
      setBusy(false);
    }
  };
  const holds = (value: EcPart, label: string, hint: string) => (
    <label className={s.choice}>
      <input type="radio" name="pos2990-export-part" value={value} checked={part === value} onChange={() => setPart(value)} />
      <span>
        <strong>{label}</strong>
        <span className={opex.cardHint}>{hint}</span>
      </span>
    </label>
  );
  const details = format === 'excel'
    ? 'The summary, then every salesperson’s orders and KPI items, a sheet each.'
    : 'The summary, then each salesperson from a new page: their orders and KPI items, closing on their summary line.';
  return (
    <Modal title={EC_EXPORT_TITLES[format]} onClose={onClose} width="min(520px, 100%)" ariaLabel={EC_EXPORT_TITLES[format]}>
      <fieldset className={s.choices} aria-label="What the file holds" disabled={busy}>
        {holds('full', 'Summary + details', details)}
        {holds('summary', 'Summary only', 'A line per salesperson under their showroom, and the total.')}
      </fieldset>
      {view.revenueLoading && (
        <p className={opex.cardHint}>The Service, KPI item and Total columns are still loading; export once they are in.</p>
      )}
      {error && <p role="alert" className={opex.error}>{error}</p>}
      <div className={opex.actions}>
        <button type="button" className={`${opex.btn} ${opex.btnPrimary}`} disabled={busy || view.revenueLoading} onClick={() => { void go(); }}>
          {busy ? 'Making the file…' : format === 'print' ? 'Print' : 'Export'}
        </button>
        <button type="button" className={BTN} onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}
