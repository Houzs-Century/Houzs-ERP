// Delivery Order — the dot-matrix template (owner 2026-09-08; Theme C before).
//
// The DO is drawn by jsPDF, so "does it match the design" is not something a
// test can assert. What IS worth pinning are the properties that make the sheet
// USABLE, each of which has already broken once in this file's history:
//
//   · the letterhead's two columns must not overlap (2990's long address ran
//     under the date on a real prod DO);
//   · the sheet is black on white, one face, nothing under 9pt, on a Letter
//     page — it is printed on an Epson LQ-310 onto 9.5 x 11 2-ply continuous
//     paper, where grey text and tinted fills dither into dots and small
//     courier was unreadable (owner 2026-09-08);
//   · the TOTAL label must not wrap ("TOT / AL" — caught in review, because the
//     row-number column is 5% wide and the label was dropped into it);
//   · a DO that spills onto a second page must repeat the column header, close
//     with exactly one signature block, and number its own pages — the combined
//     batch export puts several DOs in one file, so "page 1 of 1" is per
//     document, not per file.
//
// Everything is measured off the DRAWN output (doc.text / doc.rect /
// doc.roundedRect), never off the options object: a style rename would keep an
// options-level test green while the sheet changed.
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  DEFAULT_BRANDING,
  clearBrandingLogoCache,
  setBrandingCache,
  type BrandingLogo,
} from '../../../lib/branding';

type JsPdf = import('jspdf').jsPDF;

const BRANDING_2990 = {
  ...DEFAULT_BRANDING,
  companyName: '2990 HOME SDN. BHD.',
  registrationNo: '202501060667',
  address:
    'E-28-02 & E-28-03, Menara SUEZCAP 2, KL Gateway, No. 2, Jalan Kerinchi, '
    + 'Gerbang Kerinchi Lestari, 59200 Kuala Lumpur, Wilayah Persekutuan KL',
  postcode: '59200',
  logoR2Key: '',
};

const LOGO: BrandingLogo = {
  key: 'test-logo',
  dataUrl:
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlE'
    + 'QVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  format: 'PNG',
  width: 3508,
  height: 1561,
};

const HEADER = {
  do_number: '2990-DO-2608-006',
  status: 'dispatched',
  scanToken: null as string | null,
  do_date: '2026-08-06',
  so_doc_no: '2990-SO-2606-015',
  debtor_code: 'C-001',
  debtor_name: 'Jackal',
  expected_delivery_at: '2026-08-07',
  dispatched_at: null,
  signed_at: null,
  delivered_at: null,
  driver_name: null as string | null,
  vehicle: null as string | null,
  address1: '50, Jalan Elitis Suria, Valencia',
  address2: null,
  city: 'Sungai Buloh',
  state: 'Selangor',
  postcode: '47000',
  phone: '+60166636038',
  notes: null as string | null,
  m3_total_milli: 0,
  po_doc_no: null as string | null,
  customer_so_no: null as string | null,
  ref: null as string | null,
};

const itemAt = (i: number) => ({
  item_code: `XAMMAR-${i}(LHF)`,
  description: `SOFA XAMMAR ${i} module, a description long enough to wrap`,
  qty: 1,
  m3_milli: 1234,
  unit_price_sen: 0,
  source_pos: ['2990-PO-2607-003'],
  racks: i % 2 ? ['A-12'] : [],
});

type Span = { text: string; left: number; right: number; y: number; page: number };
type Fill = { rgb: [number, number, number]; y: number };
type Rgb = [number, number, number];

function rgbOf(args: unknown[]): Rgb {
  if (args.length >= 3) return [Number(args[0]), Number(args[1]), Number(args[2])];
  const a = args[0];
  if (typeof a === 'number') return [a, a, a];
  if (typeof a === 'string' && /^#[0-9a-f]{6}$/i.test(a)) {
    return [parseInt(a.slice(1, 3), 16), parseInt(a.slice(3, 5), 16), parseInt(a.slice(5, 7), 16)];
  }
  throw new Error(`unrecognised colour ${JSON.stringify(args)}`);
}

function capture(doc: JsPdf): {
  spans: Span[];
  fills: Fill[];
  inks: Rgb[];
  faces: string[];
  sizes: number[];
} {
  const spans: Span[] = [];
  const fills: Fill[] = [];
  const inks: Rgb[] = [];
  const faces: string[] = [];
  const sizes: number[] = [];
  let fill: [number, number, number] = [255, 255, 255];
  const page = () => (doc as unknown as { internal: { getCurrentPageInfo: () => { pageNumber: number } } })
    .internal.getCurrentPageInfo().pageNumber;

  const setFillColor = doc.setFillColor.bind(doc);
  vi.spyOn(doc, 'setFillColor').mockImplementation(((...args: unknown[]) => {
    fill = rgbOf(args);
    return (setFillColor as (...a: unknown[]) => unknown)(...args);
  }) as typeof doc.setFillColor);
  const setTextColor = doc.setTextColor.bind(doc);
  vi.spyOn(doc, 'setTextColor').mockImplementation(((...args: unknown[]) => {
    inks.push(rgbOf(args));
    return (setTextColor as (...a: unknown[]) => unknown)(...args);
  }) as typeof doc.setTextColor);
  const setFont = doc.setFont.bind(doc);
  vi.spyOn(doc, 'setFont').mockImplementation(((...args: unknown[]) => {
    faces.push(String(args[0]));
    return (setFont as (...a: unknown[]) => unknown)(...args);
  }) as typeof doc.setFont);
  const setFontSize = doc.setFontSize.bind(doc);
  vi.spyOn(doc, 'setFontSize').mockImplementation(((...args: unknown[]) => {
    sizes.push(Number(args[0]));
    return (setFontSize as (...a: unknown[]) => unknown)(...args);
  }) as typeof doc.setFontSize);

  const record = (style: unknown, y: unknown) => {
    if (typeof style === 'string' && /f/i.test(style) && typeof y === 'number') {
      fills.push({ rgb: [...fill] as [number, number, number], y });
    }
  };
  const rect = doc.rect.bind(doc);
  vi.spyOn(doc, 'rect').mockImplementation(((...args: unknown[]) => {
    record(args[4], args[1]);
    return (rect as (...a: unknown[]) => unknown)(...args);
  }) as typeof doc.rect);
  const roundedRect = doc.roundedRect.bind(doc);
  vi.spyOn(doc, 'roundedRect').mockImplementation(((...args: unknown[]) => {
    record(args[6], args[1]);
    return (roundedRect as (...a: unknown[]) => unknown)(...args);
  }) as typeof doc.roundedRect);

  const text = doc.text.bind(doc);
  vi.spyOn(doc, 'text').mockImplementation(((...args: Parameters<typeof doc.text>) => {
    const [value, x, y, options] = args;
    if (typeof x === 'number' && typeof y === 'number') {
      const opts = options as { align?: string; charSpace?: number } | undefined;
      for (const line of Array.isArray(value) ? value.map(String) : [String(value)]) {
        const w = doc.getTextWidth(line) + (opts?.charSpace ?? 0) * Math.max(0, line.length - 1);
        spans.push({
          text: line,
          left: opts?.align === 'right' ? x - w : x,
          right: opts?.align === 'right' ? x : x + w,
          y,
          page: page(),
        });
      }
    }
    return text(...args);
  }) as typeof doc.text);

  return { spans, fills, inks, faces, sizes };
}

async function renderDo(items: ReturnType<typeof itemAt>[], header: typeof HEADER = HEADER, onDoc: ((doc: JsPdf) => void) | null = null) {
  const [{ jsPDF }, { default: autoTable }, { renderDeliveryOrderInto, DO_PAGE_FORMAT }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
    import('./delivery-order-pdf'),
  ]);
  const doc = new jsPDF({ unit: 'mm', format: DO_PAGE_FORMAT });
  const captured = capture(doc);
  onDoc?.(doc);
  await renderDeliveryOrderInto(doc, autoTable, header as never, items as never, { logo: LOGO });
  return { doc, ...captured };
}

afterEach(() => {
  setBrandingCache({ ...DEFAULT_BRANDING }, 'HOUZS');
  clearBrandingLogoCache();
  vi.restoreAllMocks();
});

describe('Delivery Order — Theme C template', () => {
  test('prints every word of two 150-character address lines, above the items', async () => {
    const line = (tag: string) => Array.from({ length: 21 }, (_, i) => `${tag}${String(i).padStart(5, '0')}`).join(' ');
    const address1 = line('A'); const address2 = line('B');
    const { spans } = await renderDo([itemAt(1)], { ...HEADER, address1, address2: address2 as never });
    const words = `${address1} ${address2}`.split(' ');
    const of = (w: string) => spans.find((s) => s.text.includes(w));
    expect(words.filter((w) => !of(w))).toEqual([]);
    const item = spans.find((s) => s.text.includes('XAMMAR-1'))!;
    expect(Math.max(...words.map((w) => of(w)!.y))).toBeLessThan(item.y);
  });

  /* Owner 2026-11-27: the issue date is kept on the record, never printed. */
  test('the printed DO carries no issue date', async () => {
    const { spans } = await renderDo([itemAt(1)]);
    const text = spans.map((s) => s.text).join(' ');
    expect(text).not.toMatch(/Issued/);
    expect(text).not.toContain('2026/08/06');
  });

  test('the letterhead columns never overlap, however long the address', async () => {
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const { spans } = await renderDo([itemAt(1)]);

    const meta = spans.filter(
      (s) => ['DELIVERY ORDER', `No. : ${HEADER.do_number}`, 'TRIP'].includes(s.text) && s.y < 50,
    );
    expect(meta.length).toBeGreaterThanOrEqual(2);
    const metaLeft = Math.min(...meta.map((s) => s.left));

    const company = spans.filter(
      (s) => s.y < 50 && !meta.includes(s) && s.text.trim() !== '',
    );
    expect(company.length).toBeGreaterThan(0);
    expect(Math.max(...company.map((s) => s.right))).toBeLessThan(metaLeft);

    expect(Math.min(...company.map((s) => s.left))).toBeGreaterThan(20);
  });

  test('the customer account code is not printed on the customer copy', async () => {
    /* Owner 2026-09-21: debtor_code is an internal account number and no longer
       rides beside the customer name on the copy the customer receives. The
       field is still carried on the header for search / dedup, so a value is
       supplied here to prove it is DROPPED, not merely missing from the fixture. */
    const { spans } = await renderDo([itemAt(1)], { ...HEADER, debtor_code: 'C-01427' });
    expect(spans.some((s) => s.text.startsWith('Customer :'))).toBe(true);
    expect(spans.some((s) => s.text === 'C-01427')).toBe(false);
    expect(spans.some((s) => s.text === HEADER.debtor_code)).toBe(false);
  });

  /* The sheet goes through an Epson LQ-310 (24-pin, black ribbon) onto 9.5 x 11
     2-ply continuous paper (owner 2026-09-08). On that printer the Theme C
     sheet was unreadable for three separate reasons, and each is pinned as its
     own property so a regression names the one it broke. Every one of these
     is measured off the DRAWN output: autoTable applies its cell styles through
     the same setters, so its cells are in the population too. */
  test('the sheet is black on white: no fill of any colour, every ink pure black', async () => {
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const { fills, inks, spans } = await renderDo([itemAt(1), itemAt(2), itemAt(3)]);

    expect(spans.length).toBeGreaterThan(20);
    expect(fills).toEqual([]);
    expect(inks.length).toBeGreaterThan(0);
    const notBlack = inks.filter((rgb) => rgb.some((c) => c !== 0));
    expect(notBlack).toEqual([]);
  });

  test('one face, and nothing under the 9pt floor', async () => {
    /* 字体统一 (owner): the courier / helvetica mix is gone. Helvetica is also
       the family ensurePdfCjkFont redirects onto the CJK subset, so this is
       what lets a Chinese address paint in EVERY cell. And 24 pins at 180dpi
       cannot form a 7.5pt glyph — the floor is the theme's DO_SIZE.min, and a
       size added under it fails here rather than smudging on the second ply. */
    const { DO_SIZE, SANS } = await import('./delivery-order-theme');
    setBrandingCache({ ...BRANDING_2990, csPhone: '+60 11-1110 8855', csEmail: 'ops@2990shome.com' }, '2990');
    const { faces, sizes } = await renderDo(
      Array.from({ length: 30 }, (_, i) => itemAt(i + 1)),
      { ...HEADER, driver_name: 'Ah Seng', vehicle: 'WXY 1234', notes: 'Call the guardhouse.' } as typeof HEADER,
    );

    expect(faces.length).toBeGreaterThan(0);
    expect(new Set(faces)).toEqual(new Set([SANS]));
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(DO_SIZE.min);
  });

  test('the page is Letter — the 9.5 x 11 continuous form between its perforations', async () => {
    const { doc } = await renderDo([itemAt(1)]);
    const size = doc.internal.pageSize;
    expect(size.getWidth()).toBeCloseTo(215.9, 0);
    expect(size.getHeight()).toBeCloseTo(279.4, 0);
    const { spans } = await renderDo([itemAt(1)]);
    const footer = spans.find((s) => s.text.startsWith('By signing above'));
    expect(footer).toBeDefined();
    expect(footer!.y).toBeLessThan(279.4 - 8);
    expect(footer!.y).toBeGreaterThan(279.4 - 20);
  });

  test('the TOTAL label prints as one word, not wrapped into the number rail', async () => {
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const { spans } = await renderDo([itemAt(1), itemAt(2)]);
    expect(spans.some((s) => s.text === 'TOTAL')).toBe(true);
    expect(spans.some((s) => s.text === 'TOT' || s.text === 'AL')).toBe(false);
  });

  test('row numbers are zero-padded so the rail keeps its width', async () => {
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const { spans } = await renderDo(Array.from({ length: 11 }, (_, i) => itemAt(i + 1)));
    expect(spans.some((s) => s.text === '01')).toBe(true);
    expect(spans.some((s) => s.text === '09')).toBe(true);
    expect(spans.some((s) => s.text === '11')).toBe(true);
    const railX = spans.find((s) => s.text === '01')!.left;
    expect(spans.some((s) => Math.abs(s.left - railX) < 0.5 && /^\d$/.test(s.text))).toBe(false);
  });

  test('a spilled DO repeats its column header, signs once, and numbers its own pages', async () => {
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const { doc, spans } = await renderDo(Array.from({ length: 30 }, (_, i) => itemAt(i + 1)));
    expect(doc.getNumberOfPages()).toBeGreaterThan(1);

    const headerPages = new Set(spans.filter((s) => s.text === 'ITEM CODE').map((s) => s.page));
    const rowPages = new Set(spans.filter((s) => s.text.startsWith('XAMMAR-')).map((s) => s.page));
    expect(rowPages.size).toBeGreaterThan(1);
    for (const page of rowPages) expect(headerPages.has(page)).toBe(true);

    const signatures = spans.filter((s) => s.text === 'Customer Acknowledged Receipt');
    expect(signatures).toHaveLength(1);
    expect(signatures[0]!.page).toBe(doc.getNumberOfPages());

    const total = doc.getNumberOfPages();
    for (let p = 1; p <= total; p += 1) {
      expect(spans.some((s) => s.page === p && s.text === `${HEADER.do_number} · Page : ${p} of ${total}`))
        .toBe(true);
    }
  });

  test('a combined export numbers each DO from 1, not from the file', async () => {
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const [{ jsPDF }, { default: autoTable }, { renderDeliveryOrderInto }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable'),
      import('./delivery-order-pdf'),
    ]);
    const doc = new jsPDF({ unit: 'mm', format: 'letter' });
    const { spans } = capture(doc);

    await renderDeliveryOrderInto(doc, autoTable, HEADER as never, [itemAt(1)] as never, { logo: LOGO });
    doc.addPage();
    await renderDeliveryOrderInto(
      doc,
      autoTable,
      { ...HEADER, do_number: '2990-DO-2608-007' } as never,
      [itemAt(1)] as never,
      { logo: LOGO },
    );

    expect(spans.some((s) => s.text === '2990-DO-2608-006 · Page : 1 of 1')).toBe(true);
    expect(spans.some((s) => s.text === '2990-DO-2608-007 · Page : 1 of 1')).toBe(true);
  });

  test('both companies print our SO number and the customer Ref No.', async () => {
    /* Owner 2026-08-07. The customer reference resolves po_doc_no →
       customer_so_no → ref, the same order the DO detail page uses, so the sheet
       and the screen never name a different one. */
    const withRefs = {
      ...HEADER,
      po_doc_no: 'CUST-PO-8891',
      customer_so_no: 'CUST-SO-1',
      ref: 'REF-1',
    };

    setBrandingCache({ ...DEFAULT_BRANDING }, 'HOUZS');
    const houzs = await renderDo([itemAt(1)], withRefs as typeof HEADER);
    expect(houzs.spans.some((s) => s.text === 'SO No')).toBe(true);
    expect(houzs.spans.some((s) => s.text === 'Ref No.')).toBe(true);
    expect(houzs.spans.some((s) => s.text === 'SO Ref')).toBe(false);
    expect(houzs.spans.some((s) => s.text === 'CUST-PO-8891')).toBe(true);

    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const two990 = await renderDo([itemAt(1)], withRefs as typeof HEADER);
    expect(two990.spans.some((s) => s.text === 'SO Ref')).toBe(true);
    expect(two990.spans.some((s) => s.text === 'Ref No.')).toBe(true);
    expect(two990.spans.some((s) => s.text === 'CUST-PO-8891')).toBe(true);
  });

  test('a line with no goods source yet prints its PO, its SO remark and the header note', async () => {
    const { sourceCellValues } = await import('./delivery-order-pdf');
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const line = {
      ...itemAt(1),
      description: 'DINING CHAIR',
      source_pos: [] as string[],
      so_po_numbers: ['2990-PO-2611-113'],
      so_remark: 'DC-209 LB',
    };
    const { spans } = await renderDo([line], { ...HEADER, note: 'Supplier delivers direct' } as typeof HEADER);
    const text = spans.map((s) => s.text).join(' ');
    expect(text).toContain('PO: 2990-PO-2611-113');
    expect(sourceCellValues(line)).toEqual([]);
    expect(text).toContain('Remark: DC-209 LB');
    expect(text).toContain('Supplier delivers direct');
  });

  test('the customer reference falls back through the three columns in order', async () => {
    setBrandingCache({ ...DEFAULT_BRANDING }, 'HOUZS');
    const noPo = await renderDo(
      [itemAt(1)],
      { ...HEADER, po_doc_no: null, customer_so_no: 'CUST-SO-1', ref: 'REF-1' } as typeof HEADER,
    );
    expect(noPo.spans.some((s) => s.text === 'CUST-SO-1')).toBe(true);

    const refOnly = await renderDo(
      [itemAt(1)],
      { ...HEADER, po_doc_no: null, customer_so_no: null, ref: 'REF-1' } as typeof HEADER,
    );
    expect(refOnly.spans.some((s) => s.text === 'REF-1')).toBe(true);
  });

  test('driver, vehicle and the delivery note print when the record has them', async () => {
    /* Driver, vehicle and the note were dropped by the handoff's block and put
       back on the owner's call (2026-08-07): the driver's sheet is exactly where
       they are needed. The customer code was on that list too until the owner had
       it removed (2026-09-21) — an internal account number off the customer copy
       — so it is asserted ABSENT below. */
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const { spans } = await renderDo(
      [itemAt(1)],
      {
        ...HEADER,
        driver_name: 'Ah Seng',
        vehicle: 'WXY 1234',
        notes: 'Call the guardhouse on arrival, unit is behind the clubhouse.',
      } as typeof HEADER,
    );
    expect(spans.some((s) => s.text === 'Driver')).toBe(true);
    expect(spans.some((s) => s.text === 'Ah Seng')).toBe(true);
    expect(spans.some((s) => s.text === 'Vehicle')).toBe(true);
    expect(spans.some((s) => s.text === 'WXY 1234')).toBe(true);
    expect(spans.some((s) => s.text === HEADER.debtor_code)).toBe(false);
    expect(spans.some((s) => s.text === 'Note:')).toBe(true);
    expect(spans.some((s) => s.text.includes('guardhouse'))).toBe(true);
  });

  test('an unassigned run prints no dashed Driver / Vehicle rows', async () => {
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const { spans } = await renderDo([itemAt(1)]);
    expect(spans.some((s) => s.text === 'Driver')).toBe(false);
    expect(spans.some((s) => s.text === 'Vehicle')).toBe(false);
    expect(spans.some((s) => s.text === 'Note:')).toBe(false);
  });

  test('the Salesperson row prints in DELIVERY DETAILS only when the record carries one', async () => {
    /* Owner 2026-09-21: the delivery-details block gains "who sold it". The PDF
       cannot run the staff lookup, so the caller passes the resolved name; the
       row is omitted (not dashed) when absent, the Driver / Vehicle rule. */
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const withRep = await renderDo([itemAt(1)], { ...HEADER, salesperson: 'Wei Siang' } as typeof HEADER);
    expect(withRep.spans.some((s) => s.text === 'Salesperson')).toBe(true);
    expect(withRep.spans.some((s) => s.text === 'Wei Siang')).toBe(true);

    const without = await renderDo([itemAt(1)]);
    expect(without.spans.some((s) => s.text === 'Salesperson')).toBe(false);
  });

  test('the ship-from warehouse prints by name, falls back to its code, and is omitted when unrecorded', async () => {
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const named = await renderDo(
      [itemAt(1)],
      { ...HEADER, warehouse_name: 'Balakong Warehouse', warehouse_code: 'BLK' } as typeof HEADER,
    );
    const label = named.spans.find((s) => s.text === 'Warehouse');
    expect(label).toBeDefined();
    const value = named.spans.find((s) => s.text === 'Balakong Warehouse');
    expect(value).toBeDefined();
    expect(value!.y).toBe(label!.y);
    expect(value!.left).toBeGreaterThan(label!.right);
    expect(named.spans.some((s) => s.text === 'BLK')).toBe(false);

    const codeOnly = await renderDo([itemAt(1)], { ...HEADER, warehouse_name: null, warehouse_code: 'BLK' } as typeof HEADER);
    expect(codeOnly.spans.some((s) => s.text === 'BLK')).toBe(true);

    const none = await renderDo([itemAt(1)]);
    expect(none.spans.some((s) => s.text === 'Warehouse')).toBe(false);
  });

  test('the DELIVERY DETAILS block does not print a Status row', async () => {
    /* Owner 2026-09-21: the customer's copy states what is delivered, not the
       order's workflow state. HEADER.status is 'dispatched', so a value exists
       to prove the row is dropped, not merely blank. */
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const { spans } = await renderDo([itemAt(1)]);
    expect(spans.some((s) => s.text === 'Status')).toBe(false);
    expect(spans.some((s) => s.text.toUpperCase() === 'DISPATCHED')).toBe(false);
  });

  test('a DO whose table runs into the lower third closes on ONE Letter page', async () => {
    /* Owner 2026-09-21: real Houzs DOs (e.g. HC-DO-2609-167) spilled a near-empty
       second Letter sheet because the closing block reserved ~26mm of blank above
       the signature rule. The reserve is now ~12mm (the rule is still struck at a
       fixed baseline, so a short DO's signing space is unchanged), plus a little
       vertical tightening, so a DO whose table runs into the lower third keeps
       its signature on the SAME page. This mix ends well past the OLD threshold.
       Uses Houzs branding (a normal-length letterhead) so the case mirrors the
       real HC-DO-2609-167; 2990's very long address is its own taller letterhead. */
    setBrandingCache(
      {
        ...DEFAULT_BRANDING,
        companyName: 'Houzs Century Sdn Bhd',
        address:
          'LOT 1831-(B), Jalan KPB 1, Kawasan Perindustrian Balakong, '
          + '43300 Seri Kembangan, Selangor',
        csPhone: '011-6155 6133',
        csEmail: 'operation@houzscentury.com',
      },
      'HOUZS',
    );
    const tall = (i: number, ft: string, cm: string) => ({
      ...itemAt(i),
      description: `JAGER BEDFRAME (${ft}) (${cm}) PC151-01 / DIVAN 8" + LEG 0" / GAP 12" / T.Heights 20"`,
    });
    const short = (i: number, desc: string) => ({ ...itemAt(i), description: desc, source_pos: [], racks: [] });
    const items = [
      short(1, 'ERGOTEX FLEXICARE-C MATTRESS (152X190X30CM)'),
      short(2, 'ERGOTEX PUREZONE-S MATTRESS (183X190X35CM)'),
      tall(3, '6FT', '183X190CM'),
      tall(4, '5FT', '152X190CM'),
      short(5, 'NTYR-MEMORY FOAM CONTOUR PILLOW'),
      short(6, 'MATTRESS PROTECTOR TENCEL (KING)'),
      short(7, 'MATTRESS PROTECTOR TENCEL (QUEEN)'),
    ];
    const { doc, spans } = await renderDo(items, { ...HEADER, scanToken: 'a'.repeat(64) });
    const finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 0;
    expect(finalY).toBeGreaterThan(206.8);
    expect(doc.getNumberOfPages()).toBe(1);
    const sig = spans.filter((s) => s.text === 'Customer Acknowledged Receipt');
    expect(sig).toHaveLength(1);
    expect(sig[0]!.page).toBe(1);
  });

  test('a stacked logo gets the same presence as a wide one', async () => {
    /* The handoff's 28.8 x 14.6mm box was sized around 2990's WIDE mark, which
       fills it edge to edge. Houzs's lockup is stacked and near-square: in a box
       that flat it is height-bound and lands at half the width — which is what
       the owner saw on a real Houzs DO (2026-08-07). The height allowance is now
       20mm, so a square mark covers about the same AREA as the wide one, and a
       wide mark is untouched. */
    const drawn: Array<{ w: number; h: number }> = [];
    const [{ jsPDF }, { default: autoTable }, { renderDeliveryOrderInto }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable'),
      import('./delivery-order-pdf'),
    ]);

    const measure = async (width: number, height: number) => {
      const doc = new jsPDF({ unit: 'mm', format: 'letter' });
      const addImage = doc.addImage.bind(doc);
      vi.spyOn(doc, 'addImage').mockImplementation(((...args: unknown[]) => {
        drawn.push({ w: Number(args[4]), h: Number(args[5]) });
        return (addImage as (...a: unknown[]) => unknown)(...args);
      }) as typeof doc.addImage);
      await renderDeliveryOrderInto(doc, autoTable, HEADER as never, [itemAt(1)] as never, {
        logo: { ...LOGO, width, height },
      });
      return drawn[drawn.length - 1]!;
    };

    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const wide = await measure(3508, 1561);
    const square = await measure(1024, 1024);

    expect(wide.w).toBeCloseTo(28.8, 1);
    expect(wide.h).toBeCloseTo(28.8 / (3508 / 1561), 1);

    expect(square.h).toBeGreaterThan(14.6);
    const ratio = (square.w * square.h) / (wide.w * wide.h);
    expect(ratio).toBeGreaterThan(0.85);
    expect(ratio).toBeLessThan(1.15);

    expect(wide.w / wide.h).toBeCloseTo(3508 / 1561, 1);
    expect(square.w / square.h).toBeCloseTo(1, 1);
  });

  test('the logo sits in the middle of the company block, not pinned to its top', async () => {
    setBrandingCache(
      { ...BRANDING_2990, csPhone: '+60 11-6155 6133', csEmail: 'operation@houzscentury.com' },
      '2990',
    );
    const images: Array<{ y: number; h: number }> = [];
    const { spans } = await renderDo([itemAt(1)], HEADER, (doc) => {
      const addImage = doc.addImage.bind(doc);
      vi.spyOn(doc, 'addImage').mockImplementation(((...args: unknown[]) => {
        images.push({ y: Number(args[3]), h: Number(args[5]) });
        return (addImage as (...a: unknown[]) => unknown)(...args);
      }) as typeof doc.addImage);
    });
    const logo = images[0]!;
    const top = spans.find((s) => s.text === BRANDING_2990.companyName)!.y - 4;
    const bottom = spans.find((s) => s.text === 'operation@houzscentury.com')!.y;
    expect(Math.abs(logo.y + logo.h / 2 - (top + bottom) / 2)).toBeLessThan(2);
  });

  test('the customer-service contact prints when the company has set one', async () => {
    /* Owner 2026-08-07. Editable per company in Settings → Branding, and kept
       apart from the headline phone/email on purpose. */
    setBrandingCache(
      { ...BRANDING_2990, csPhone: '+60 11-1110 8855', csEmail: 'operation@houzscentury.com' },
      '2990',
    );
    const { spans } = await renderDo([itemAt(1)]);
    expect(spans.some((s) => s.text === 'Customer Service')).toBe(true);
    expect(spans.some((s) => s.text.includes('11-1110 8855'))).toBe(true);
    expect(spans.some((s) => s.text.includes('operation@houzscentury.com'))).toBe(true);
  });

  test('an unset contact falls back to that same company phone and email', async () => {
    setBrandingCache(
      { ...BRANDING_2990, csPhone: '', csEmail: '', phone: '+60 3-1234 5678', email: 'hello@2990shome.com' },
      '2990',
    );
    const { spans } = await renderDo([itemAt(1)]);
    expect(spans.some((s) => s.text === 'Customer Service')).toBe(true);
    expect(spans.some((s) => s.text.includes('hello@2990shome.com'))).toBe(true);
    expect(spans.some((s) => s.text.includes('houzscentury.com'))).toBe(false);
  });

  test('a company with neither contact prints no such line', async () => {
    setBrandingCache({ ...BRANDING_2990, csPhone: '', csEmail: '', phone: '', email: '' }, '2990');
    const { spans } = await renderDo([itemAt(1)]);
    expect(spans.some((s) => s.text === 'Customer Service')).toBe(false);
  });

  test('the dedicated fields WIN over the headline ones', async () => {
    setBrandingCache(
      {
        ...BRANDING_2990,
        csPhone: '+60 11-1110 8855', csEmail: 'operation@2990shome.com',
        phone: '+60 3-0000 0000', email: 'reception@2990shome.com',
      },
      '2990',
    );
    const { spans } = await renderDo([itemAt(1)]);
    expect(spans.some((s) => s.text.includes('11-1110 8855'))).toBe(true);
    expect(spans.some((s) => s.text.includes('operation@2990shome.com'))).toBe(true);
    expect(spans.some((s) => s.text.includes('reception@'))).toBe(false);
    expect(spans.some((s) => s.text.includes('0000 0000'))).toBe(false);
  });

  test('one half of the contact is enough — the line prints what there is', async () => {
    setBrandingCache({ ...BRANDING_2990, csPhone: '', csEmail: 'ops@2990shome.com' }, '2990');
    const { spans } = await renderDo([itemAt(1)]);
    expect(spans.some((s) => s.text === 'Customer Service')).toBe(true);
    expect(spans.some((s) => s.text.includes('ops@2990shome.com'))).toBe(true);
    expect(spans.some((s) => s.text.trim().startsWith('·') || s.text.trim().endsWith('·'))).toBe(false);
  });

  test('the Consignment Note reuse drops the picking columns and keeps its own title', async () => {
    setBrandingCache({ ...BRANDING_2990 }, '2990');
    const [{ jsPDF }, { default: autoTable }, { renderDeliveryOrderInto }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable'),
      import('./delivery-order-pdf'),
    ]);
    const doc = new jsPDF({ unit: 'mm', format: 'letter' });
    const { spans } = capture(doc);
    await renderDeliveryOrderInto(doc, autoTable, HEADER as never, [itemAt(1)] as never, {
      docTitle: 'CONSIGNMENT NOTE',
      docNoLabel: 'CN No',
      showPicking: false,
      logo: LOGO,
    });

    expect(spans.some((s) => s.text === 'CONSIGNMENT NOTE')).toBe(true);
    expect(spans.some((s) => s.text === 'SOURCE PO')).toBe(false);
    expect(spans.some((s) => s.text === 'RACK')).toBe(false);
    expect(spans.some((s) => s.text === 'QTY')).toBe(true);
  });

  test('a photo-carrying line is marked, and a failed fetch never breaks the sheet', async () => {
    const queries = await import('./sales-order-queries');
    vi.spyOn(queries, 'fetchDoItemPhotoBlob').mockRejectedValue(new Error('offline'));

    const withPhoto = [
      { ...itemAt(1), id: 'line-1', photo_urls: ['so-items/SO-1/line-1/a.jpg'] },
      itemAt(2),
    ] as unknown as ReturnType<typeof itemAt>[];
    const { spans } = await renderDo(withPhoto, { ...HEADER, id: 'do-row-1' } as typeof HEADER);

    expect(spans.some((s) => s.text.includes('(photo)'))).toBe(true);
    expect(spans.some((s) => s.text === 'ITEM PHOTOS')).toBe(false);
  });

  test('without a header id (the CN reuse) no photo fetch is even attempted', async () => {
    const queries = await import('./sales-order-queries');
    const spy = vi.spyOn(queries, 'fetchDoItemPhotoBlob').mockRejectedValue(new Error('offline'));

    const withPhoto = [
      { ...itemAt(1), id: 'line-1', photo_urls: ['so-items/SO-1/line-1/a.jpg'] },
    ] as unknown as ReturnType<typeof itemAt>[];
    await renderDo(withPhoto);

    expect(spy).not.toHaveBeenCalled();
  });

  /* Owner 2026-12-04: the DO goes to the customer, so a PO / rack not yet locked
     at dispatch prints plain, with no star and no note under the table. */
  test('a worked-out PO and rack still print, with no star and no footnote', async () => {
    const { spans } = await renderDo([{ ...itemAt(1), source_state: 'worked_out' } as ReturnType<typeof itemAt>]);
    const texts = spans.map((s) => s.text);
    expect(texts).toContain('2990-PO-2607-003');
    expect(texts.some((t) => t.includes('A-12'))).toBe(true);
    expect(texts.some((t) => t.endsWith(' *'))).toBe(false);
    expect(texts.some((t) => t.includes('not locked at dispatch'))).toBe(false);
  });
});
