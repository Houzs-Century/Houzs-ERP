import type { Env } from '../env';

const MAX_HOLD_SOS = 500;
const SO_DOC_NO_RE = /^[A-Z0-9][A-Z0-9-]{2,39}$/;

type SettingsDb = Env['DB'];

export const mrpHoldKey = (companyId: number | null): string =>
  `mrp_hold_sos:company:${companyId ?? 'none'}`;

/** Trimmed, upper-cased, de-duplicated SO numbers; anything that is not one is dropped. */
export function normalizeHoldSos(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out = new Set<string>();
  for (const v of input) {
    const s = String(v ?? '').trim().toUpperCase();
    if (SO_DOC_NO_RE.test(s)) out.add(s);
  }
  return [...out].sort().slice(0, MAX_HOLD_SOS);
}

/** The company's extra SO numbers held off the MRP ordering list. Throws on a failed read. */
export async function loadMrpHoldSos(db: SettingsDb, companyId: number | null): Promise<string[]> {
  const row = await db
    .prepare(`SELECT value FROM app_settings WHERE key = ?`)
    .bind(mrpHoldKey(companyId))
    .first<{ value: string }>();
  if (!row?.value) return [];
  try {
    return normalizeHoldSos(JSON.parse(row.value));
  } catch {
    return [];
  }
}

/** Replaces the company's hold list and returns what was stored. */
export async function saveMrpHoldSos(db: SettingsDb, companyId: number | null, input: unknown): Promise<string[]> {
  const soDocNos = normalizeHoldSos(input);
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
    )
    .bind(mrpHoldKey(companyId), JSON.stringify(soDocNos))
    .run();
  return soDocNos;
}
