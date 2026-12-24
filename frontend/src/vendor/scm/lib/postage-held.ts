export type WaitingDo = { id: string; doNumber: string };

/** A 409 `held_for_postage`: goods a postage DO holds while the courier has not answered. */
export type PostageHeld = { item: string; qty: number; waitingDos: WaitingDo[] };

export const POSTAGE_HELD_ERROR = 'held_for_postage';

/** What the caller gets once the dialog was read. A notify with only this text is not shown again. */
export const POSTAGE_HELD_TOLD = 'Nothing was saved: the goods are set aside for postage.';

const isWaitingDo = (d: unknown): d is WaitingDo =>
  typeof (d as WaitingDo | null)?.id === 'string' && typeof (d as WaitingDo).doNumber === 'string';

export function parsePostageHeld(body: string): PostageHeld | null {
  try {
    const j = JSON.parse(body) as { error?: unknown; item?: unknown; qty?: unknown; waitingDos?: unknown };
    if (j.error !== POSTAGE_HELD_ERROR || typeof j.item !== 'string' || typeof j.qty !== 'number' || !Array.isArray(j.waitingDos)) return null;
    const waitingDos = j.waitingDos.filter(isWaitingDo);
    return waitingDos.length > 0 ? { item: j.item, qty: j.qty, waitingDos } : null;
  } catch {
    return null;
  }
}

export function postageHeldTitle(method: string, path: string): string {
  if (path.startsWith('/delivery-orders-mfg')) {
    if (path.endsWith('/status')) return "Can't confirm this DO";
    if (method === 'POST' && !path.includes('/items')) return "Can't create this DO";
  }
  return "Can't save this change";
}

export function postageHeldText({ item, qty, waitingDos }: PostageHeld): string {
  const head = `${qty} ${item} set aside for postage.`;
  return waitingDos.length === 1
    ? `${head} This postage DO is waiting for the courier's answer. Try again when it is confirmed or cancelled.`
    : `${head} These postage DOs are waiting for the courier's answer. Try again when they are confirmed or cancelled.`;
}
