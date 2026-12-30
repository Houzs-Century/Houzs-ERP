import type { Context, MiddlewareHandler } from 'hono';
import { getSupabaseService, isSupabaseConfigured } from '../../db/supabase';
import type { Env, Variables } from '../env';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped SCM client every engine passes around
type Sb = any;

/** `scm.app_config` key of the one switch for postage by SPX, for both companies. No row: never turned on. */
export const POSTAGE_SWITCH_KEY = 'scm.postage_by_spx';

/** `changedBy` and `changedAt` are null while nobody ever changed it. */
export type PostageSwitch = { on: boolean; changedBy: string | null; changedAt: string | null };

export const POSTAGE_OFF = { error: 'postage_off', message: 'Postage by SPX is turned off. Ask IT if you need it.' } as const;

type Row = { value: string; updated_at: string };

/** Reads the switch from the database at every call: when it is turned off, the next request must know. Throws on a failed read. */
export async function readPostageSwitch(sb: Sb, giveUp: AbortSignal | null): Promise<PostageSwitch> {
  const asked = sb.from('app_config').select('value, updated_at').eq('key', POSTAGE_SWITCH_KEY);
  const { data, error } = await (giveUp ? asked.abortSignal(giveUp) : asked).maybeSingle();
  if (error) throw new Error(`Could not read whether postage by SPX is on: ${error.message}`);
  const row = data as Row | null;
  if (!row) return { on: false, changedBy: null, changedAt: null };
  const value = JSON.parse(row.value) as { on?: unknown; by?: unknown };
  return { on: value.on === true, changedBy: typeof value.by === 'string' ? value.by : null, changedAt: row.updated_at };
}

export const postageIsOn = async (sb: Sb): Promise<boolean> => (await readPostageSwitch(sb, null)).on;

/** Whether to show the postage screens, for `/auth/me`. A read that fails or takes over 3 seconds hides them instead of stopping the sign-in; the server still decides at every call. */
export async function postageShownInErp(env: Env): Promise<boolean> {
  if (!isSupabaseConfigured(env)) return false;
  try {
    return (await readPostageSwitch(getSupabaseService(env), AbortSignal.timeout(3000))).on;
  } catch (e) {
    console.error('[postage-switch]', e);
    return false;
  }
}

/** Turns it on or off. Throws when it was not saved. */
export async function savePostageSwitch(sb: Sb, on: boolean, by: string): Promise<PostageSwitch> {
  const changedAt = new Date().toISOString();
  const { error } = await sb.from('app_config').upsert({
    key: POSTAGE_SWITCH_KEY, value: JSON.stringify({ on, by }), updated_at: changedAt,
    description: 'Postage by SPX, one switch for both companies. Changed on Settings > Courier. Read by scm/lib/postage-switch.ts.',
  }, { onConflict: 'key' });
  if (error) throw new Error(`Could not save whether postage by SPX is on: ${error.message}`);
  return { on, changedBy: by, changedAt };
}

/** Refuses a postage route while postage by SPX is off. Goes on the route itself: these routers share their path with the DO router. */
export const requirePostageOn: MiddlewareHandler<{ Bindings: Env; Variables: Variables }> = async (c: Context<{ Bindings: Env; Variables: Variables }>, next) => {
  let on: boolean;
  try {
    on = await postageIsOn(c.get('supabase'));
  } catch (e) {
    console.error('[postage-switch]', e);
    return c.json({ error: 'load_failed', message: 'Could not check whether postage by SPX is on. Please try again.' }, 500);
  }
  if (!on) return c.json(POSTAGE_OFF, 409);
  await next();
};
