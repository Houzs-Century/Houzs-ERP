export const DOC_FILE_ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';

/* Excel and Word, for a Files card whose document keeps them (the voucher,
   owner 2026-12-03: attach excel 和 word, 不需要OCR, attach 就好). Every scan /
   OCR picker stays on DOC_FILE_ACCEPT. Extensions too: Windows without
   Office gives these files no type. */
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const XLS = 'application/vnd.ms-excel';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DOC = 'application/msword';
export const OFFICE_FILE_ACCEPT = `.xlsx,.xls,.docx,.doc,${XLSX},${XLS},${DOCX},${DOC}`;

/** 'Excel' / 'Word' for an Office file, else null (opened in a tab, not downloaded). */
export const officeKind = (mime: string): 'Excel' | 'Word' | null =>
  mime === XLSX || mime === XLS ? 'Excel' : mime === DOCX || mime === DOC ? 'Word' : null;

/** The MIME a picked file is sent as. The browser's `File.type` is empty for a
    file a scanner or a chat app saved without one, and a few tools write
    `application/x-pdf` or `image/jpg` — all refused by the server's allowlist
    as "not an image or a PDF" (owner 2026-10-15: attach 不到 pdf). The
    extension decides when the type is missing or not one the server takes;
    a type the server takes is kept as is. One home for every upload site. */
export const docFileMime = (f: Pick<File, 'name' | 'type'>): string => {
  const given = (f.type || '').toLowerCase();
  if (DOC_FILE_ACCEPT.split(',').includes(given) || officeKind(given)) return given;
  const ext = (f.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]) ?? '';
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'xlsx') return XLSX;
  if (ext === 'xls') return XLS;
  if (ext === 'docx') return DOCX;
  if (ext === 'doc') return DOC;
  if (given === 'application/x-pdf') return 'application/pdf';
  if (given === 'image/jpg') return 'image/jpeg';
  return given || 'application/pdf';
};
