import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  POSTCODE_AREA, POSTCODE_DIFFERS, buildGeocodeUrl, clearRememberedMisses, composeAddress, disputedPostcode, geocodeAddressCached, normalizeAddress, parseGeocode,
} from './geocode';

describe('normalizeAddress', () => {
  it('lower-cases, strips punctuation, collapses whitespace', () => {
    expect(normalizeAddress('12, Jalan A/1.')).toBe('12 jalan a 1');
    expect(normalizeAddress('  12   Jalan   A 1 ')).toBe('12 jalan a 1');
  });
  it('collapses trivial variants of the same address to one key', () => {
    expect(normalizeAddress('12, Jalan A/1.')).toBe(normalizeAddress('12 Jalan A 1'));
  });
  it('returns empty string for blank input', () => {
    expect(normalizeAddress('')).toBe('');
    expect(normalizeAddress(null)).toBe('');
    expect(normalizeAddress('   ')).toBe('');
  });
});

describe('composeAddress', () => {
  it('joins present parts with commas, skipping blanks', () => {
    expect(composeAddress({ address1: '12 Jalan A', address2: '', postcode: '53100', state: 'Kuala Lumpur' }))
      .toBe('12 Jalan A, 53100, Kuala Lumpur');
  });
  it('leaves no stray comma when a line is missing', () => {
    expect(composeAddress({ address1: '12 Jalan A', postcode: '53100' })).toBe('12 Jalan A, 53100');
  });
  it('is empty when nothing is present', () => {
    expect(composeAddress({})).toBe('');
  });
});

describe('buildGeocodeUrl', () => {
  it('URL-encodes the address and biases to Malaysia', () => {
    const url = buildGeocodeUrl('12 Jalan A, 53100', 'KEY123');
    expect(url).toContain('address=12%20Jalan%20A%2C%2053100');
    expect(url).toContain('region=my');
    expect(url).toContain('components=country:MY');
    expect(url).toContain('key=KEY123');
  });
});

describe('parseGeocode', () => {
  it('extracts lat/lng + formatted address + precision on OK', () => {
    const hit = parseGeocode({
      status: 'OK',
      results: [{
        formatted_address: '12, Jalan A, 53100 KL',
        geometry: { location: { lat: 3.21, lng: 101.7 }, location_type: 'ROOFTOP' },
      }],
    });
    expect(hit).toEqual({ lat: 3.21, lng: 101.7, formattedAddress: '12, Jalan A, 53100 KL', locationType: 'ROOFTOP' });
  });
  it('returns null on a non-OK status', () => {
    expect(parseGeocode({ status: 'ZERO_RESULTS', results: [] })).toBeNull();
  });
  it('returns null on the null island (0,0 with no location)', () => {
    expect(parseGeocode({ status: 'OK', results: [{ geometry: { location: { lat: 0, lng: 0 } } }] })).toBeNull();
  });
  it('returns null when lat/lng are missing', () => {
    expect(parseGeocode({ status: 'OK', results: [{ geometry: {} }] })).toBeNull();
  });
});

describe('buildGeocodeUrl — Singapore', () => {
  it('a Singapore address is searched in Singapore, a Malaysian one in Malaysia', () => {
    expect(buildGeocodeUrl('621 Woodlands Drive 52, 730621, Singapore', 'K')).toContain('components=country:SG');
    expect(buildGeocodeUrl('12 Jalan A, 53100, Kuala Lumpur, Malaysia', 'K')).toContain('components=country:MY');
  });
});

describe('disputedPostcode', () => {
  it("names the address's own postcode when Google answered in another one", () => {
    expect(disputedPostcode('1 JLN SU 26, SERING UKANG, 68000, Selangor', '1, Jalan SU 26, 68100 Batu Caves, Selangor, Malaysia')).toBe('68000');
  });
  it('reads the last 5-digit number as the postcode, not a lot number', () => {
    expect(disputedPostcode('Lot 50202, Persiaran Mahogani, 47810, Selangor', 'Persiaran Mahogani, 47810 Petaling Jaya')).toBeNull();
  });
  it('is null when the address names the answered postcode too, when either has none, and in Singapore', () => {
    expect(disputedPostcode('16 Jalan Gangsa 8, 81300 Skudai, 81000, Johor', '16, Jalan Gangsa 8, 81300 Skudai')).toBeNull();
    expect(disputedPostcode('12 Jalan A, Selangor', '12, Jalan A, 68100 Batu Caves')).toBeNull();
    expect(disputedPostcode('12 Jalan A, 68000', 'Jalan A, Selangor')).toBeNull();
    expect(disputedPostcode('Blk 12345, Woodlands, 730621, Singapore', '1 Road, 54321')).toBeNull();
  });
});

type CacheRow = { lat: number; lng: number; formatted_address: string | null; location_type: string | null; geocoded_at: string };

function cacheSb(rows: Partial<Record<string, CacheRow>>) {
  return {
    from: () => {
      let key = '';
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (_col: string, k: string) => { key = k; return q; };
      q.gte = () => q;
      q.maybeSingle = () => Promise.resolve({ data: rows[key] ?? null, error: null });
      q.upsert = (row: CacheRow & { normalized_address: string }) => { rows[row.normalized_address] = row; return Promise.resolve({ error: null }); };
      return q;
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a stand-in for the scm PostgREST client
  } as any;
}

const google = (answers: Partial<Record<string, { at: [number, number]; formatted: string }>>) => vi.fn((url: string) => {
  const a = answers[new URL(url).searchParams.get('address') ?? ''];
  return Promise.resolve(new Response(JSON.stringify(a
    ? { status: 'OK', results: [{ formatted_address: a.formatted, geometry: { location: { lat: a.at[0], lng: a.at[1] }, location_type: 'ROOFTOP' } }] }
    : { status: 'ZERO_RESULTS', results: [] })));
});

describe('geocodeAddressCached - a pin in another town than the postcode', () => {
  const env = { GOOGLE_MAPS_API_KEY: 'k' };
  const typed = '1 JLN SU 26, SERING UKANG, 68000, Selangor';
  const batuCaves = { at: [3.2326, 101.6437] as [number, number], formatted: '1, Jalan SU 26, 68100 Batu Caves, Selangor, Malaysia' };
  const ampang = { at: [3.15, 101.76] as [number, number], formatted: '68000 Ampang, Selangor, Malaysia' };
  beforeEach(() => clearRememberedMisses());
  afterEach(() => vi.unstubAllGlobals());

  it('becomes the postcode area, and the second read asks Google nothing', async () => {
    const sb = cacheSb({});
    const fetchSpy = google({ [typed]: batuCaves, '68000, Malaysia': ampang });
    vi.stubGlobal('fetch', fetchSpy);
    expect(await geocodeAddressCached(sb, env, typed)).toMatchObject({ lat: 3.15, lng: 101.76, locationType: POSTCODE_AREA });
    expect(await geocodeAddressCached(sb, env, typed)).toMatchObject({ lat: 3.15, locationType: POSTCODE_AREA });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('a wrong pin cached before this check is moved, keeping the 30-day clock of the data it uses', async () => {
    const rows: Partial<Record<string, CacheRow>> = {
      [normalizeAddress(typed)]: { lat: 3.2326, lng: 101.6437, formatted_address: batuCaves.formatted, location_type: 'ROOFTOP', geocoded_at: '2026-12-23T00:00:00Z' },
      '68000 malaysia': { lat: 3.15, lng: 101.76, formatted_address: ampang.formatted, location_type: 'APPROXIMATE', geocoded_at: '2026-12-20T00:00:00Z' },
    };
    const fetchSpy = google({});
    vi.stubGlobal('fetch', fetchSpy);
    expect(await geocodeAddressCached(cacheSb(rows), env, typed)).toMatchObject({ lat: 3.15, locationType: POSTCODE_AREA });
    expect(rows[normalizeAddress(typed)]).toMatchObject({ lat: 3.15, location_type: POSTCODE_AREA, geocoded_at: '2026-12-20T00:00:00Z' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a street near its postcode area keeps its own pin', async () => {
    const near = { at: [3.16, 101.75] as [number, number], formatted: '1, Jalan B, 55000 Kuala Lumpur, Malaysia' };
    vi.stubGlobal('fetch', google({ '1 Jalan B, 68000': near, '68000, Malaysia': ampang }));
    expect(await geocodeAddressCached(cacheSb({}), env, '1 Jalan B, 68000')).toMatchObject({ lat: 3.16, locationType: POSTCODE_DIFFERS });
  });

  it('the pin stays when the postcode itself cannot be placed', async () => {
    vi.stubGlobal('fetch', google({ [typed]: batuCaves, '68000, Malaysia': { at: [4.2, 102], formatted: 'Malaysia' } }));
    expect(await geocodeAddressCached(cacheSb({}), env, typed)).toMatchObject({ lat: 3.2326, locationType: 'ROOFTOP' });
  });
});
