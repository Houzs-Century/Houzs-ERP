// @ts-ignore — qrcode-generator ships its own .d.ts but the typings don't
import qrcode from 'qrcode-generator';
import { drawQrIntoPdf as drawQrWith, qrEncoderFrom } from '../../../../../shared/src/vendor/scm/lib/pdf-qr';

export { doScanUrl, qrEncoderFrom, type QrEncode, type QrModules } from '../../../../../shared/src/vendor/scm/lib/pdf-qr';

export const encodeQr = qrEncoderFrom(qrcode);

type Doc = Parameters<typeof drawQrWith>[0];

/** Draw `text` as a QR at (x, y), at least `sizeMm` square; returns the drawn size (shared/.../pdf-qr.ts). */
export function drawQrIntoPdf(doc: Doc, text: string, x: number, y: number, sizeMm: number): number {
  return drawQrWith(doc, text, x, y, sizeMm, encodeQr);
}
