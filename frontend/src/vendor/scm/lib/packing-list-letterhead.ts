/* The packing list head names the companies whose DOs are on the sheet (owner 2026-12-01): one
   company prints its own logo and legal name; a TMS sheet carrying Houzs and 2990 DOs prints both
   logos side by side. Not the active company's branding regardless of content. */

import {
  defaultBrandingForCompany, fetchCompanyLetterhead, getBrandingCompanyCode, getBrandingLogoCache, HOUZS_COMPANY_CODE,
  type BrandingLogo,
} from '../../../lib/branding';
import { COMPANY } from './pdf-common';

export type SheetBrand = { code: string | null; name: string; logo: BrandingLogo | null };

export type SheetLetterheads = ReadonlyMap<string, SheetBrand>;

const norm = (code: string): string => code.trim().toUpperCase();

/** The distinct company codes on a sheet, Houzs first, then by code. */
export function sheetCompanyCodes(dos: ReadonlyArray<{ company_code: string | null }>): string[] {
  const codes = new Set<string>();
  for (const d of dos) if (d.company_code && d.company_code.trim()) codes.add(norm(d.company_code));
  return [...codes].sort((a, b) => Number(b === HOUZS_COMPANY_CODE) - Number(a === HOUZS_COMPANY_CODE) || a.localeCompare(b));
}

/** The active company's head, as the sheet printed before company labels existed. */
export function activeSheetBrand(): SheetBrand {
  return { code: norm(getBrandingCompanyCode()), name: COMPANY.name, logo: getBrandingLogoCache() };
}

/**
 * The head brands for one sheet (or one part of a split sheet): one per company on it, in
 * `sheetCompanyCodes` order. A company whose letterhead could not be read prints the active head
 * when it is the active company, else its default name with no logo. No company known = active.
 */
export function sheetBrands(codes: readonly string[], letterheads: SheetLetterheads, active: SheetBrand): SheetBrand[] {
  if (codes.length === 0) return [active];
  return codes.map((code) => letterheads.get(code)
    ?? (active.code === code ? active : { code, name: defaultBrandingForCompany(code).companyName, logo: null }));
}

/** Reads each company's letterhead once for a print run. Off the browser (tests) it reads nothing. */
export async function loadSheetLetterheads(codes: readonly string[]): Promise<Map<string, SheetBrand>> {
  const out = new Map<string, SheetBrand>();
  if (typeof window === 'undefined') return out;
  const read = await Promise.all([...new Set(codes.map(norm))].map((code) => fetchCompanyLetterhead(code)));
  for (const lh of read) if (lh) out.set(lh.code, { code: lh.code, name: lh.name, logo: lh.logo });
  return out;
}
