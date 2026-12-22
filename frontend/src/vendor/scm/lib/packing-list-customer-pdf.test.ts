import { writeFileSync } from 'node:fs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_BRANDING, clearBrandingLogoCache, setBrandingCache } from '../../../lib/branding';
import type { PackingItem, PackingRegionDo, PackingRegionRow } from './packing-list-queries';
import { buildPickSections, customerStops, pickSectionsByCustomer } from './packing-list-model';

const asked: string[] = [];
vi.mock('./authed-fetch', () => ({ authedFetch: async (path: string) => { asked.push(path); throw new Error('offline in tests'); } }));
vi.mock('./pdf-common', async (orig) => ({ ...(await orig<typeof import('./pdf-common')>()), deliverPdf: () => {} }));

type JsPdf = import('jspdf').jsPDF;
type Span = { text: string; left: number; right: number; y: number; size: number; page: number };

const PAGE_W = 215.9;
const PAGE_H = 279.4;
const M = 14;

function capture(doc: JsPdf): Span[] {
  const spans: Span[] = [];
  const page = () => (doc as unknown as { internal: { getCurrentPageInfo: () => { pageNumber: number } } })
    .internal.getCurrentPageInfo().pageNumber;
  const text = doc.text.bind(doc);
  vi.spyOn(doc, 'text').mockImplementation(((...args: Parameters<typeof doc.text>) => {
    const [value, x, y, options] = args;
    if (typeof x === 'number' && typeof y === 'number') {
      const opts = options as { align?: string } | undefined;
      const lineH = (doc.getFontSize() * doc.getLineHeightFactor() * 25.4) / 72;
      const lines = Array.isArray(value) ? value.map(String) : String(value).split(/\n/);
      lines.forEach((line, i) => {
        if (!line.trim()) return;
        const w = doc.getTextWidth(line);
        const left = opts?.align === 'right' ? x - w : opts?.align === 'center' ? x - w / 2 : x;
        spans.push({ text: line, left, right: left + w, y: y + i * lineH, size: doc.getFontSize(), page: page() });
      });
    }
    return text(...args);
  }) as typeof doc.text);
  return spans;
}

function clashesOf(spans: Span[]): string[] {
  const out: string[] = [];
  const byPage = new Map<number, Span[]>();
  for (const s of spans) byPage.set(s.page, [...(byPage.get(s.page) ?? []), s]);
  for (const [p, ss] of byPage) {
    for (let i = 0; i < ss.length; i += 1) {
      for (let j = i + 1; j < ss.length; j += 1) {
        const a = ss[i]!; const b = ss[j]!;
        const lineH = (Math.min(a.size, b.size) * 25.4) / 72 * 0.85;
        const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        if (xOverlap > 0.3 && Math.abs(a.y - b.y) < lineH) out.push(`p${p}: "${a.text}" / "${b.text}"`);
      }
    }
  }
  return out;
}

afterEach(() => {
  setBrandingCache({ ...DEFAULT_BRANDING }, 'HOUZS');
  clearBrandingLogoCache();
  vi.restoreAllMocks();
});

const item = (code: string, group: string, qty: number, extra: Partial<PackingItem> = {}): PackingItem => ({
  line_no: 1, item_code: code, description: `${code} description`, qty,
  rack: 'Rack 3', rack_locked: true, po: 'HC-PO-2611-004', po_locked: true, worked_out: false,
  item_group: group, variants: null, description2: null, so_line_no: null, ...extra,
});

const regionDo = (n: number, plate: string | null, items: PackingItem[], extra: Partial<PackingRegionDo> = {}): PackingRegionDo => ({
  do_id: `do-${n}`, do_number: `HC-DO-2611-${100 + n}`, do_status: 'DRAFT', so_doc_no: `HC-SO-2610-${200 + n}`,
  debtor_code: `C-${n}`, customer_name: `CUSTOMER ${n}`, address: `${n}, Jalan Test`, phone: '0123', time_range: null, m3_milli: null, company_code: 'HOUZS', company_label: 'Houzs',
  lorry_plate: plate, driver_name: null, driver_phone: null, helper_1_name: null, helper_2_name: null,
  trip_no: null, trip_stop_no: null, state: 'Selangor', country: null,
  units: items.reduce((s, i) => s + i.qty, 0), items, ...extra,
});

const region = (dos: PackingRegionDo[], extra: Partial<PackingRegionRow> = {}): PackingRegionRow => ({
  region: 'KL', label: 'KL/SEL', do_count: dos.length, customer_count: dos.length,
  units: dos.reduce((s, d) => s + d.units, 0),
  lorry_plates: [...new Set(dos.map((d) => d.lorry_plate).filter((p): p is string => !!p))].sort(),
  not_arranged: dos.filter((d) => !d.lorry_plate).length, dos, ...extra,
});

function realisticRegion(): PackingRegionRow {
  const plates = ['VJK 8821', 'VJK 8821', 'VJK 8821', 'WXY 1234', 'WXY 1234', 'WXY 1234', null, null, null];
  return region(plates.map((plate, i) => {
    const n = i + 1;
    return regionDo(n, plate, [
      item(n % 2 ? 'AKM-MAT-Q10' : 'GD-MAT-K-HYB', 'mattress', 1, { rack: `Rack ${3 + (n % 2)}` }),
      n % 3 === 0
        ? item(`XAM-1S-${n}`, 'sofa', 1, { rack: 'Rack 15', po: 'HC-PO-2611-021' })
        : item(n % 2 ? 'BF-Q-OAK' : 'BF-K-WAL', 'bedframe', 1, { rack: `Rack ${7 + n}`, po: `HC-PO-2611-01${n}`, variants: { colourLabel: 'Natural Oak', divanHeight: '12"' } }),
      item('PIL-STD', 'accessories', 2, { rack: 'Rack 12', po: 'HC-PO-2610-088' }),
    ], { customer_name: ['LIAW TECK CHAI', 'JOAN YIING', 'PHOON JIA YEONG', 'SHAIRUIMIE MOHAMAD NOOR', 'FAUZIAH BINTI BAKAR', 'MOHAMAD FAIZAL B. ABDULLAH', 'TAN AH KOW', 'LIM MEI LING', 'RAJESH KUMAR'][i] });
  }));
}

const LONG_NAME = 'MOHAMAD FAIZAL BIN ABDULLAH @ AHMAD ZULKARNAIN ENTERPRISE SDN BHD (KAJANG BRANCH)';
const LONG_DESC = 'SOFA ZANOTTI 3-SEATER WITH LEFT HAND FACING CHAISE AND STORAGE OTTOMAN, PREMIUM TECH FABRIC';

function stressRegion(): PackingRegionRow {
  const dos: PackingRegionDo[] = [];
  const groups = ['mattress', 'bedframe', 'accessories', 'sofa', 'other-thing'];
  for (let n = 1; n <= 30; n += 1) {
    const items: PackingItem[] = [];
    for (let i = 0; i < 3 + (n % 3); i += 1) {
      const g = groups[(n + i) % groups.length]!;
      items.push(item(`${g.slice(0, 3).toUpperCase()}-${n % 4}-${i}-XL-LONGCODE`, g, 1 + (i % 2), {
        description: `${LONG_DESC} ${n}.${i}`,
        variants: g === 'sofa' || g === 'bedframe' ? { colourLabel: 'Charcoal Grey Boucle Weave', legHeight: '6" black metal' } : null,
        rack: i % 4 === 0 ? null : `Rack L${n}.${i}, Rack L${n + 1}.${i}`,
        po: i % 5 === 0 ? null : `HC-PO-2611-0${n}${i}, HC-PO-2610-9${i}`,
      }));
    }
    const plate = n % 4 === 0 ? null : ['VJK 8821', 'WXY 1234', 'BNM 5520'][n % 3]!;
    dos.push(regionDo(n, plate, items, { customer_name: n % 2 ? LONG_NAME : `CUSTOMER ${n}` }));
  }
  return region(dos, { label: 'KL/SEL' });
}

async function render(r: PackingRegionRow, runUrl: string | null = null) {
  setBrandingCache({ ...DEFAULT_BRANDING, logoR2Key: '' }, 'HOUZS');
  const [{ jsPDF }, { default: autoTable }, { renderPackingCustomersInto }] = await Promise.all([
    import('jspdf'), import('jspdf-autotable'), import('./packing-list-pdf'),
  ]);
  const doc = new jsPDF({ unit: 'mm', format: 'letter' });
  const spans = capture(doc);
  await renderPackingCustomersInto(doc, autoTable, r, { date: '2026-11-28', runUrl, letterheads: new Map(), scope: 'tms', part: null });
  return { doc, spans };
}


describe('By customer packing list (owner 2026-12-22): the lorry sheet without lorry or sequence', () => {
  test('customers are numbered by name, whatever lorry they ride', () => {
    const r = realisticRegion();
    const names = customerStops(r).map((s) => s.customer_name);
    expect(names).toEqual([...names].sort((a, b) => a!.localeCompare(b!)));
    const moved = { ...r, dos: [...r.dos].reverse().map((d) => ({ ...d, lorry_plate: 'ZZZ 1' })) };
    expect(customerStops(moved).map((s) => [s.stop_no, s.do_number])).toEqual(customerStops(r).map((s) => [s.stop_no, s.do_number]));
  });

  test('Part A lists customers and sofa orders lowest number first', () => {
    const sections = pickSectionsByCustomer(buildPickSections(customerStops(realisticRegion()), () => ''));
    const pillows = sections.find((s) => s.category === 'ACCESSORIES')!.rows[0]!;
    expect(pillows.customers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const sofa = sections.find((s) => s.category === 'SOFA')!.groups.map((g) => g.stop_no);
    expect(sofa).toEqual([...sofa].sort((a, b) => a - b));
  });

  test('prints Part A and Part B with every DO once, and no lorry, driver or loading wording', async () => {
    const r = realisticRegion();
    r.dos.forEach((d) => { d.driver_name = 'AH MENG'; });
    const { doc, spans } = await render(r);
    const all = spans.map((s) => s.text).join('\n');
    expect(all).toContain('Region : KL/SEL');
    expect(all).toContain('PART A · PICK BY CATEGORY');
    expect(all).toContain('PART B · BY CUSTOMER');
    for (const d of r.dos) expect(spans.filter((s) => s.text === `DO ${d.do_number}`)).toHaveLength(1);
    for (const word of [/VJK 8821/, /WXY 1234/, /AH MENG/, /lorry/i, /driver/i, /Not arranged/, /last customer/i]) expect(all).not.toMatch(word);
    const order = customerStops(r).map((s) => `DO ${s.do_number}`);
    expect(spans.filter((s) => order.includes(s.text)).map((s) => s.text)).toEqual(order);
    if (process.env.PACKING_PDF_OUT) writeFileSync(process.env.PACKING_PDF_OUT, Buffer.from(doc.output('arraybuffer')));
  });

  test('a long region: no overlap and nothing off the page', async () => {
    const { doc, spans } = await render(stressRegion());
    expect(doc.getNumberOfPages()).toBeGreaterThan(3);
    expect(clashesOf(spans)).toEqual([]);
    for (const s of spans) {
      expect(s.left).toBeGreaterThanOrEqual(M - 0.6);
      expect(s.right).toBeLessThanOrEqual(PAGE_W - M + 0.6);
      expect(s.y).toBeLessThanOrEqual(PAGE_H - 4);
    }
    if (process.env.PACKING_PDF_OUT) writeFileSync(`${process.env.PACKING_PDF_OUT}.long.pdf`, Buffer.from(doc.output('arraybuffer')));
  });

  test('asks for the same QR as the By region sheet, so one scan counts for both, also in parts', async () => {
    const { generatePackingCustomersPdf, generatePackingRegionsPdf } = await import('./packing-list-pdf');
    const big = region(Array.from({ length: 65 }, (_, i) => regionDo(i + 1, i % 2 ? 'VJK 8821' : null, [item('PIL', 'accessories', 1)], { customer_name: `NAME ${99 - i}` })));
    const opts = { date: '2026-11-28', action: 'save', scope: 'company' } as const;
    const tokenAsks = () => asked.filter((p) => p.includes('region-day-scan-token'));
    asked.length = 0;
    await generatePackingRegionsPdf([big], opts);
    const regionAsks = tokenAsks();
    asked.length = 0;
    await generatePackingCustomersPdf([big], opts);
    expect(regionAsks).toHaveLength(2);
    expect(tokenAsks()).toEqual(regionAsks);
  });
});
