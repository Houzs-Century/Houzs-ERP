import { describe, expect, test } from 'vitest';
import { stripPhotoMetadata } from './strip-photo-metadata';

const str = (s: string) => [...s].map((c) => c.charCodeAt(0));
const cat = (...p: Array<number[] | Uint8Array>) => new Uint8Array(p.flatMap((x) => [...x]));
const has = (b: Uint8Array, s: string) => String.fromCharCode(...b).includes(s);
const le32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];
const be32 = (n: number) => le32(n).reverse();

const seg = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 255, ...payload];
const exif = (orientation: number) => seg(0xe1, [
  ...str('Exif'), 0, 0, ...str('II'), 0x2a, 0, 8, 0, 0, 0, 2, 0,
  0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0,
  0x25, 0x88, 4, 0, 1, 0, 0, 0, 99, 0, 0, 0,
  0, 0, 0, 0, ...str('GPS 3.0738N 101.5183E')]);
const SCAN = [...seg(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];
const TABLE = seg(0xdb, [0, 1, 2, 3]);
const ICC = seg(0xe2, [...str('ICC_PROFILE'), 0, 1, 1, 9]);
const JFIF = seg(0xe0, [...str('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const jpeg = (o: number) => cat(
  [0xff, 0xd8], JFIF, seg(0xe0, [...str('JFXX'), 0, 0x10, ...str('SECRET-PREVIEW')]), exif(o), seg(0xe1, str('http://ns.adobe.com/xap/1.0/ SECRET-XMP')),
  ICC, seg(0xe2, str('MPF SECRET-SECOND-PICTURE')), seg(0xed, str('Photoshop SECRET-IPTC')), seg(0xfe, str('SECRET-COMMENT')),
  TABLE, SCAN, TABLE, SCAN, [0xff, 0xd9], str('SECRET-TRAILER GPS 3.0738N'));

describe('a photo leaves without its hidden data', () => {
  test('JPEG: place, phone, captions and anything after the picture go; pixels, colour and orientation stay', () => {
    const out = stripPhotoMetadata(jpeg(6))!;
    expect(has(out, 'GPS')).toBe(false);
    expect(has(out, 'SECRET')).toBe(false);
    const turned = [0xff, 0xe1, 0, 0x22, ...str('Exif'), 0, 0, ...str('MM'), 0, 0x2a, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
    expect([...out]).toEqual([...cat([0xff, 0xd8], turned, JFIF, ICC, TABLE, SCAN, TABLE, SCAN, [0xff, 0xd9])]);
  });

  test('JPEG: a preview inside the JFIF header goes with the header', () => {
    const out = stripPhotoMetadata(cat([0xff, 0xd8], seg(0xe0, [...str('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, ...str('SECRET-PREVIEW')]), TABLE, SCAN, [0xff, 0xd9]))!;
    expect([...out]).toEqual([...cat([0xff, 0xd8], TABLE, SCAN, [0xff, 0xd9])]);
  });

  test('JPEG already upright: no orientation is added, and cleaning twice changes nothing', () => {
    const out = stripPhotoMetadata(jpeg(1))!;
    expect(has(out, 'Exif')).toBe(false);
    expect([...stripPhotoMetadata(out)!]).toEqual([...out]);
    const turned = stripPhotoMetadata(jpeg(8))!;
    expect([...stripPhotoMetadata(turned)!]).toEqual([...turned]);
  });

  test('WebP: EXIF and XMP go, the header says so, and the length is right', () => {
    const chunk = (id: string, data: number[]) => [...str(id), ...le32(data.length), ...data, ...(data.length & 1 ? [0] : [])];
    const body = [...chunk('VP8X', [0x2c, 0, 0, 0, 1, 0, 0, 1, 0, 0]), ...chunk('ICCP', [7, 7]), ...chunk('VP8 ', [1, 2, 3]), ...chunk('EXIF', str('GPS 3.0738N')), ...chunk('XMP ', str('SECRET'))];
    const out = stripPhotoMetadata(cat(str('RIFF'), le32(body.length + 4), str('WEBP'), body))!;
    const kept = [...chunk('VP8X', [0x20, 0, 0, 0, 1, 0, 0, 1, 0, 0]), ...chunk('ICCP', [7, 7]), ...chunk('VP8 ', [1, 2, 3])];
    expect([...out]).toEqual([...cat(str('RIFF'), le32(kept.length + 4), str('WEBP'), kept)]);
  });

  test('bytes that belong to nothing are dropped, and the picture still goes', () => {
    const stray = cat([0xff, 0xd8], JFIF, [0, 0, 7], TABLE, [0xff, 0xff], SCAN, [0xff, 0xd9]);
    expect([...stripPhotoMetadata(stray)!]).toEqual([...cat([0xff, 0xd8], JFIF, TABLE, SCAN, [0xff, 0xd9])]);
    const body = [...str('VP8 '), ...le32(4), 1, 2, 3, 4];
    const webp = cat(str('RIFF'), le32(body.length + 4), str('WEBP'), body);
    expect([...stripPhotoMetadata(cat(webp, str('SECRET-TRAILER after the end')))!]).toEqual([...webp]);
  });

  test('PNG: text and EXIF blocks go, the picture stays', () => {
    const chunk = (id: string, data: number[]) => [...be32(data.length), ...str(id), ...data, 1, 2, 3, 4];
    const head = [0x89, ...str('PNG'), 13, 10, 26, 10];
    const png = cat(head, chunk('IHDR', [0, 0, 0, 1]), chunk('eXIf', str('GPS')), chunk('tEXt', str('SECRET')), chunk('IDAT', [5, 6]), chunk('IEND', []), str('SECRET-TRAILER'));
    expect([...stripPhotoMetadata(png)!]).toEqual([...cat(head, chunk('IHDR', [0, 0, 0, 1]), chunk('IDAT', [5, 6]), chunk('IEND', []))]);
  });

  test('what does not read as a picture is not passed on', () => {
    expect(stripPhotoMetadata(cat(str('%PDF-1.7 a signed delivery order')))).toBeNull();
    expect(stripPhotoMetadata(new Uint8Array())).toBeNull();
    expect(stripPhotoMetadata(cat([0xff, 0xd8], str('not a picture at all, only its first two bytes')))).toBeNull();
    expect(stripPhotoMetadata(cat([0xff, 0xd8], JFIF, TABLE, [0xff, 0xd9]))).toBeNull();
    expect(stripPhotoMetadata(jpeg(6).slice(0, 60))).toBeNull();
  });
});
