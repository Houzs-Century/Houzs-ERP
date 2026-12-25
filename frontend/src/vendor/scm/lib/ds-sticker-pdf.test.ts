import { describe, expect, it } from 'vitest';
import { bedframePieces, stickerPages, type DsSticker } from './ds-sticker-pdf';

const tag = (over: Partial<DsSticker>): DsSticker => ({
  dsNo: 'HC-DS001', companyName: 'HOUZS CENTURY', itemCode: 'CODY-(K)', productName: null, category: 'bedframe',
  variantKey: '', warehouseCode: 'KL WAREHOUSE', rackLabel: null, date: '2026-12-17', url: 'https://x/ds/HC-DS001',
  setSeq: 1, setSize: 1, setCodes: [], pcs: null, ...over,
});

describe('bedframePieces (Hookka packing rule, owner 2026-12-17)', () => {
  it('K / Q / SK / SP ship as Headboard + 2 Divans, S / SS as Headboard + 1 Divan', () => {
    for (const s of ['K', 'Q', 'SK', 'SP']) expect(bedframePieces(`CODY-(${s})`, 'bedframe')).toEqual(['Headboard', 'Divan', 'Divan']);
    for (const s of ['S', 'SS']) expect(bedframePieces(`CODY-(${s})`, 'BEDFRAME')).toEqual(['Headboard', 'Divan']);
  });

  it('DIVAN ONLY drops the Headboard; HEADBOARD ONLY is the Headboard alone', () => {
    expect(bedframePieces('DIVAN ONLY-(Q)', 'bedframe')).toEqual(['Divan', 'Divan']);
    expect(bedframePieces('DIVAN ONLY-(SS)', 'bedframe')).toEqual(['Divan']);
    expect(bedframePieces('HEADBOARD ONLY (SPCIAL SIZE)', 'bedframe')).toEqual(['Headboard']);
  });

  it('an unknown size or a non-bedframe stays one sticker', () => {
    expect(bedframePieces('CODY ADJUSTABLE BED (KING) (S+S)', 'bedframe')).toBeNull();
    expect(bedframePieces('TRIPLET (L)(3 x SINGLE)', 'bedframe')).toBeNull();
    expect(bedframePieces('5119-1A(LHF)', 'sofa')).toBeNull();
  });
});

describe('stickerPages', () => {
  it('one Queen bedframe DS prints three pages, same DS number, numbered 1/3..3/3', () => {
    const pages = stickerPages([tag({ itemCode: 'TRION (A)-(Q)' })]);
    expect(pages.map((p) => [p.dsNo, p.piece?.name, p.piece?.seq, p.piece?.of])).toEqual([
      ['HC-DS001', 'Headboard', 1, 3], ['HC-DS001', 'Divan', 2, 3], ['HC-DS001', 'Divan', 3, 3],
    ]);
  });

  it('a sofa set keeps its compartment numbering; a bulk tag stays one page', () => {
    const sofa = stickerPages([tag({ category: 'sofa', itemCode: '5119-1A(LHF)', setSeq: 1, setSize: 2 }), tag({ category: 'sofa', itemCode: '5119-1A(RHF)', setSeq: 2, setSize: 2 })]);
    expect(sofa.map((p) => [p.setSeq, p.setSize, p.piece])).toEqual([[1, 2, null], [2, 2, null]]);
    expect(stickerPages([tag({ pcs: 4 })])).toHaveLength(1);
  });
});
