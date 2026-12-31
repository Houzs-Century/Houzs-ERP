import { Hono, type Context } from 'hono';
import { writeAudit } from '../../services/audit';
import type { Env, Variables } from '../env';
import { houzsCompanyId } from '../lib/companyScope';
import { requireHouzsPerm } from '../lib/houzs-perms';
import { postageStillOpen } from '../lib/postage-still-open';
import { takeBackSystemMarks } from '../lib/postage-to-send-mark';
import { POSTAGE_SWITCH_KEY, readPostageSwitch, savePostageSwitch } from '../lib/postage-switch';
import { supabaseAuth } from '../middleware/auth';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

const failed = (c: Ctx, message: string, e: unknown) => {
  console.error('[postage-switch]', e);
  return c.json({ error: 'load_failed', message: `${message} Please try again.` }, 500);
};

/** GET /postage-switch: is postage by SPX on, and who changed it last. */
export async function postageSwitchHandler(c: Ctx) {
  try { return c.json(await readPostageSwitch(c.get('supabase'), null)); } catch (e) { return failed(c, 'Could not read whether postage by SPX is on.', e); }
}

/** GET /postage-switch/still-open: what is unfinished, for the dialog that turns it off. */
export async function postageStillOpenHandler(c: Ctx) {
  const companyId = houzsCompanyId(c);
  if (companyId === undefined) return failed(c, 'Could not read the companies.', 'no Houzs company');
  const result = await postageStillOpen(c, companyId);
  return result.ok ? c.json(result.open) : failed(c, `Could not read ${result.what}.`, result.what);
}

const takeBack = (sb: Parameters<typeof takeBackSystemMarks>[0]): Promise<void> =>
  takeBackSystemMarks(sb).catch((e: unknown) => console.error('[postage-switch] To Send Postage marks not taken back, the next stock allocation does it:', e));

/** PUT /postage-switch { on }: for both companies. Already so: nothing is written. Off takes the system's marks back first, so none counts as messaged, and once more after the save, for an allocation that marked meanwhile. */
export async function setPostageSwitchHandler(c: Ctx) {
  let body: { on?: unknown } | null;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json', message: 'The request could not be read. Please try again.' }, 400); }
  const on = body?.on;
  if (typeof on !== 'boolean') return c.json({ error: 'invalid_body', message: 'Say whether to turn it on or off.' }, 400);
  const sb = c.get('supabase');
  const user = c.get('houzsUser');
  try {
    const now = await readPostageSwitch(sb, null);
    if (now.on === on) return c.json(now);
    if (!on) await takeBack(sb);
    const saved = await savePostageSwitch(sb, on, user?.name || user?.email || 'Unknown');
    await writeAudit(c.env, {
      action: 'postage.switch', entityType: 'app_config', entityId: POSTAGE_SWITCH_KEY,
      summary: `Postage by SPX was turned ${on ? 'on' : 'off'} for both companies`, meta: { on },
      actorId: user?.id ?? null, actorEmail: user?.email ?? null,
    });
    if (!on) await takeBack(sb);
    return c.json(saved);
  } catch (e) {
    return failed(c, 'The change was not saved.', e);
  }
}

export const postageSwitch = new Hono<{ Bindings: Env; Variables: Variables }>();
postageSwitch.use('*', supabaseAuth);
postageSwitch.use('*', requireHouzsPerm('settings.manage'));
postageSwitch.get('/', postageSwitchHandler);
postageSwitch.get('/still-open', postageStillOpenHandler);
postageSwitch.put('/', setPostageSwitchHandler);
