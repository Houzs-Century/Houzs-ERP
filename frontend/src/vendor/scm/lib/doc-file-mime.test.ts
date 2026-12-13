/* The MIME a picked file is sent as (owner 2026-10-15: attach 不到 pdf) — the
   extension decides when the browser gives no type or one the server refuses. */
import { describe, expect, test } from 'vitest';
import { DOC_FILE_ACCEPT, docFileMime, OFFICE_FILE_ACCEPT, officeKind } from './doc-file-mime';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

describe('docFileMime', () => {
  test('a type the server takes is kept', () => {
    for (const t of DOC_FILE_ACCEPT.split(',')) expect(docFileMime({ name: 'x.bin', type: t })).toBe(t);
  });
  test('no type: the extension decides', () => {
    expect(docFileMime({ name: 'Quotation OCT.PDF', type: '' })).toBe('application/pdf');
    expect(docFileMime({ name: 'IMG_0012.JPG', type: '' })).toBe('image/jpeg');
    expect(docFileMime({ name: 'sketch.jpeg', type: '' })).toBe('image/jpeg');
    expect(docFileMime({ name: 'plan.png', type: '' })).toBe('image/png');
    expect(docFileMime({ name: 'swatch.webp', type: '' })).toBe('image/webp');
  });
  test('a stray spelling with a known extension reads as the real one', () => {
    expect(docFileMime({ name: 'scan.pdf', type: 'application/x-pdf' })).toBe('application/pdf');
    expect(docFileMime({ name: 'scan.jpg', type: 'image/jpg' })).toBe('image/jpeg');
    expect(docFileMime({ name: 'scan', type: 'application/x-pdf' })).toBe('application/pdf');
  });
  test('an unknown type with no known extension is sent as given, so the server can refuse it by name', () => {
    expect(docFileMime({ name: 'page.html', type: 'text/html' })).toBe('text/html');
    expect(docFileMime({ name: 'noext', type: '' })).toBe('application/pdf');
  });
  test('Excel and Word (owner 2026-12-03): a given type is kept; with no type the extension decides, never "PDF"', () => {
    expect(docFileMime({ name: 'quote.xlsx', type: XLSX })).toBe(XLSX);
    expect(docFileMime({ name: 'QUOTE.XLSX', type: '' })).toBe(XLSX);
    expect(docFileMime({ name: 'old.xls', type: '' })).toBe('application/vnd.ms-excel');
    expect(docFileMime({ name: 'letter.docx', type: '' })).toBe(DOCX);
    expect(docFileMime({ name: 'old.doc', type: '' })).toBe('application/msword');
  });
  test('the Office picker list names the extensions and the types; officeKind labels them', () => {
    for (const t of ['.xlsx', '.xls', '.docx', '.doc', XLSX, DOCX]) expect(OFFICE_FILE_ACCEPT.split(',')).toContain(t);
    expect(DOC_FILE_ACCEPT.split(',').some((t) => OFFICE_FILE_ACCEPT.split(',').includes(t))).toBe(false);
    expect(officeKind(XLSX)).toBe('Excel');
    expect(officeKind('application/vnd.ms-excel')).toBe('Excel');
    expect(officeKind(DOCX)).toBe('Word');
    expect(officeKind('application/msword')).toBe('Word');
    expect(officeKind('application/pdf')).toBeNull();
  });
});
