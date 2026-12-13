// Excel and Word files a document may keep beside it (owner 2026-12-03:
// 「可以attach excel 和 word, 但不需要OCR 那个文件，就是attach就好」). Only a
// DocFilesSpec with `takesOffice` accepts them. They are kept and handed back
// as they came: never scanned, never read, never embedded in a print (the
// print names them on one page instead). Every scan / OCR route keeps
// DOC_FILE_MIMES (images and PDF).

/** Office MIME -> the extension its stored copy gets. */
export const OFFICE_FILE_EXT: Readonly<Record<string, string>> = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/msword': 'doc',
};

export const isOfficeMime = (mime: string): boolean => Object.prototype.hasOwnProperty.call(OFFICE_FILE_EXT, mime);
