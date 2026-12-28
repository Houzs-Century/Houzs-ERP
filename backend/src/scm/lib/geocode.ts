
import type { SupabaseClient as SupabaseClientGeneric } from '@supabase/supabase-js';
import { googleCacheCutoff } from './google-cache-expiry';
import { haversineKm } from './lorry-km';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SupabaseClient = SupabaseClientGeneric<any, any, any>;

const GEOCODE_BASE = 'https://maps.googleapis.com/maps/api/geocode/json';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface GeocodeHit extends LatLng {
  formattedAddress: string | null;
  locationType: string | null;
}

/**
 * Normalise an address into the cache key. PURE. Lower-case, strip punctuation to
 * a single space, collapse repeated whitespace, trim — so "12, Jalan A/1." and
 * "12 Jalan A 1" resolve to the same cached point. Returns '' for empty input,
 * which the caller treats as "nothing to geocode".
 */
export function normalizeAddress(raw: string | null | undefined): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Compose the geocodable address string from an SO's address parts. PURE.
 * Joins the non-empty parts with ", ", so a missing line does not leave a stray
 * comma. Postcode + state anchor the result to the right locality for Google.
 */
export function composeAddress(parts: {
  address1?: string | null;
  address2?: string | null;
  postcode?: string | null;
  state?: string | null;
  country?: string | null;
}): string {
  return [parts.address1, parts.address2, parts.postcode, parts.state, parts.country]
    .map((p) => (p ?? '').trim())
    .filter((p) => p !== '')
    .join(', ');
}

/** The country an address is in, for the geocoder's country filter: Singapore
 *  when the address names it, else Malaysia. Pinning every address to MY made a
 *  Singapore delivery unfindable (HC-SO-011153, Woodlands, 2026-11-18). PURE. */
export function geocodeCountryOf(address: string): 'MY' | 'SG' {
  return /(^|[^a-z])singapore($|[^a-z])/i.test(address) ? 'SG' : 'MY';
}

/** Build the Geocoding API URL. PURE. Biased to the address's country (MY / SG). */
export function buildGeocodeUrl(address: string, apiKey: string): string {
  const cc = geocodeCountryOf(address);
  return `${GEOCODE_BASE}?address=${encodeURIComponent(address)}&region=${cc.toLowerCase()}&components=country:${cc}&key=${apiKey}`;
}

interface GeocodeBody {
  status?: string;
  results?: Array<{
    formatted_address?: string;
    types?: string[];
    geometry?: {
      location?: { lat?: number; lng?: number };
      location_type?: string;
    };
  }>;
}

const TOO_COARSE = new Set(['country', 'administrative_area_level_1']);

/**
 * Parse a Geocoding response into a lat/lng hit. PURE. Returns null unless the
 * status is OK and a finite lat/lng came back (a 0,0 with no location is treated
 * as no hit — Malaysia is never at the null island), and null for a country- or
 * state-only result.
 */
export function parseGeocode(body: GeocodeBody): GeocodeHit | null {
  if (body.status !== 'OK' || !body.results?.length) return null;
  const top = body.results[0];
  if ((top.types ?? []).some((t) => TOO_COARSE.has(t))) return null;
  const loc = top.geometry?.location;
  const lat = Number(loc?.lat);
  const lng = Number(loc?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  return {
    lat,
    lng,
    formattedAddress: top.formatted_address ?? null,
    locationType: top.geometry?.location_type ?? null,
  };
}

/** `location_type` of a pin moved to its postcode area: Google's answer was in another town. */
export const POSTCODE_AREA = 'POSTCODE_AREA';
/** `location_type` of a pin kept although its postcode differs: it is near the address's own postcode area. */
export const POSTCODE_DIFFERS = 'POSTCODE_DIFFERS';
/** How far from its own postcode area an answer in another postcode may be. */
export const WRONG_TOWN_KM = 10;

const postcodesIn = (text: string | null): string[] => (text ?? '').match(/(?<!\d)\d{5}(?!\d)/g) ?? [];

/**
 * The address's own postcode when Google answered in a postcode the address
 * never names, else null. PURE. "JLN SU 26, 68000" (Ampang) was once
 * answered with Jalan SU 26, 68100 Batu Caves, 15 km away. Malaysia only.
 */
export function disputedPostcode(address: string, formattedAddress: string | null): string | null {
  if (geocodeCountryOf(address) === 'SG') return null;
  const asked = postcodesIn(address);
  const own = asked.at(-1);
  const got = postcodesIn(formattedAddress).at(-1);
  return own && got && !asked.includes(got) ? own : null;
}

/** Whether a point still has to be checked against its address's postcode. PURE. */
export function needsPostcodeCheck(address: string, hit: Pick<GeocodeHit, 'formattedAddress' | 'locationType'>): boolean {
  return hit.locationType !== POSTCODE_AREA && hit.locationType !== POSTCODE_DIFFERS
    && disputedPostcode(address, hit.formattedAddress) !== null;
}

const MISS_TTL_MS = 6 * 60 * 60 * 1000;
const MISS_MAX = 5000;
const recentMisses = new Map<string, number>();

export function rememberMiss(key: string, now: number): void {
  if (recentMisses.size >= MISS_MAX) {
    const oldest = recentMisses.keys().next().value;
    if (oldest !== undefined) recentMisses.delete(oldest);
  }
  recentMisses.set(key, now + MISS_TTL_MS);
}

export function missedRecently(key: string, now: number): boolean {
  const until = recentMisses.get(key);
  if (until === undefined) return false;
  if (until > now) return true;
  recentMisses.delete(key);
  return false;
}

/** Test seam: forget every remembered miss. */
export function clearRememberedMisses(): void {
  recentMisses.clear();
}

type StoredHit = GeocodeHit & { geocodedAt: string };

/** One geocode_cache row as a hit, or null when it has no usable point. PURE. */
export function cachedHit(row: Record<string, unknown>): StoredHit | null {
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return {
    lat,
    lng,
    formattedAddress: (row.formattedAddress ?? row.formatted_address ?? null) as string | null,
    locationType: (row.locationType ?? row.location_type ?? null) as string | null,
    geocodedAt: String(row.geocodedAt ?? row.geocoded_at ?? ''),
  };
}

async function store(sb: SupabaseClient, key: string, raw: string, hit: StoredHit): Promise<void> {
  try {
    await sb.from('geocode_cache').upsert(
      {
        normalized_address: key,
        raw_address: raw,
        formatted_address: hit.formattedAddress,
        lat: hit.lat,
        lng: hit.lng,
        location_type: hit.locationType,
        geocoded_at: hit.geocodedAt,
      },
      { onConflict: 'normalized_address' },
    );
  } catch { }
}

async function checkPostcode(
  sb: SupabaseClient,
  env: { GOOGLE_MAPS_API_KEY?: string },
  raw: string,
  hit: StoredHit,
): Promise<StoredHit> {
  const own = disputedPostcode(raw, hit.formattedAddress);
  if (own === null) return hit;
  const areaAddress = `${own}, Malaysia`;
  if (normalizeAddress(areaAddress) === normalizeAddress(raw)) return hit;
  const area = await lookup(sb, env, areaAddress);
  if (!area || !postcodesIn(area.formattedAddress).includes(own)) return hit;
  return haversineKm(area, hit) > WRONG_TOWN_KM
    ? { ...area, locationType: POSTCODE_AREA }
    : { ...hit, locationType: POSTCODE_DIFFERS };
}

/**
 * Geocode ONE address, cache-first. Returns null when there is nothing to
 * geocode, no API key, or Google could not resolve it — the caller degrades
 * gracefully (that stop drops out of the route with a reason).
 *
 * Reads scm.geocode_cache by the normalized key; on a miss it calls Google once,
 * writes the row (best-effort — a cache write failure never fails the geocode),
 * and returns the point. Never throws. An answer in another town than the
 * address's postcode becomes the postcode area (`locationType` POSTCODE_AREA).
 */
export async function geocodeAddressCached(
  sb: SupabaseClient,
  env: { GOOGLE_MAPS_API_KEY?: string },
  rawAddress: string | null | undefined,
): Promise<GeocodeHit | null> {
  return lookup(sb, env, rawAddress);
}

async function lookup(
  sb: SupabaseClient,
  env: { GOOGLE_MAPS_API_KEY?: string },
  rawAddress: string | null | undefined,
): Promise<StoredHit | null> {
  const raw = (rawAddress ?? '').trim();
  const key = normalizeAddress(raw);
  if (key === '') return null;

  const apiKey = env.GOOGLE_MAPS_API_KEY;
  let cached: StoredHit | null = null;
  try {
    const { data } = await sb
      .from('geocode_cache')
      .select('lat, lng, formatted_address, location_type, geocoded_at')
      .eq('normalized_address', key)
      .gte('geocoded_at', googleCacheCutoff(new Date()))
      .maybeSingle();
    if (data) cached = cachedHit(data as Record<string, unknown>);
  } catch { }
  if (cached) {
    if (!apiKey || !needsPostcodeCheck(raw, cached)) return cached;
    const checked = await checkPostcode(sb, env, raw, cached);
    if (checked !== cached) await store(sb, key, raw, checked);
    return checked;
  }

  if (!apiKey) return null;
  if (missedRecently(key, Date.now())) return null;

  let hit: GeocodeHit | null = null;
  try {
    const resp = await fetch(buildGeocodeUrl(raw, apiKey), { signal: AbortSignal.timeout(8_000) });
    if (!resp.ok) return null;
    hit = parseGeocode((await resp.json()) as GeocodeBody);
  } catch {
    return null;
  }
  if (!hit) { rememberMiss(key, Date.now()); return null; }

  const checked = await checkPostcode(sb, env, raw, { ...hit, geocodedAt: new Date().toISOString() });
  await store(sb, key, raw, checked);
  return checked;
}
