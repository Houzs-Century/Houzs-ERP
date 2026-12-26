import { noAnswerIsUnknown } from "./mcp-outcome";
import type { RouteWriteDeps } from "./mcp-route-writes";

const SO_BASE = "/api/scm/mfg-sales-orders";

/** The sales order a line write is on, from the line route's own path. Null when the path is not one. */
export function soDocOf(path: string): string | null {
  const m = new RegExp(`^${SO_BASE}/([^/]+)/items(?:/|$)`).exec(path);
  return m ? decodeURIComponent(m[1] as string) : null;
}

/** A lock the AI took for one call: the person's own name is on it, and the id says which approval it came from. */
export const leaseTokenFor = (rowId: string, now: number): string => `so-lease-ai-${rowId}-${now}`;

export const LEASE_REFUSED = "Not done: the sales order would not open for editing just now. Try again in a minute.";
export const LEASE_HELD = "Not done: someone has this sales order open for editing right now. Try again when they are finished.";
export const LEASE_MOVED = "Not done: the sales order changed while this was waiting. Read it again and propose again.";

type Out = { status: number; body: unknown };

/**
 * Run ONE sales-order line write holding the order's edit lock, which those routes demand of every writer, the
 * ERP's own screen included (owner 2026-12-24). Three armed calls, the same three the screen makes: reserve the
 * lock on the version just read, do the write, release the lock. The release runs even when the write throws, so
 * a refused photo does not leave a colleague locked out. It gives back the version the RESERVE returned, never the
 * one that was read: a reserve bumps the order's version, and releasing on the stale one is refused by the route's
 * own version check, which left the order locked for the whole lease while the person was told it was done.
 *
 * The three lease keys are written HERE and never taken from a proposal: the catalogue leaves them off this
 * route's body on purpose, so no proposed change can reserve a lock, and this is the protocol rather than a change.
 */
export async function withSoLineLease(
  deps: RouteWriteDeps,
  a: { rowId: string; docNo: string; company: string | null; version: number },
  run: (lease: string) => Promise<Out>,
): Promise<Out | { problem: string; status: number }> {
  const lease = leaseTokenFor(a.rowId, deps.now());
  const header = `${SO_BASE}/${encodeURIComponent(a.docNo)}`;
  const patch = (actionId: string, body: unknown): Promise<Out> => deps.write(actionId, "PATCH", header, body, a.company, undefined, null);
  const taken = await noAnswerIsUnknown(patch(`${a.rowId}#lease`, { version: a.version, reserveLineWrites: true, lineWriteLeaseToken: lease }));
  if (taken.status < 200 || taken.status >= 300) return { problem: leaseProblem(taken.status, taken.body), status: taken.status };
  const held = Number((taken.body as { version?: unknown } | null)?.version ?? a.version);
  let out: Out | null = null;
  try {
    out = await run(lease);
    return out;
  } finally {
    const given = await patch(`${a.rowId}#release`, { version: held, completeLineWrites: true, lineWriteLeaseToken: lease }).catch(() => ({ status: 0, body: null }));
    if (out && (given.status < 200 || given.status >= 300)) out.body = withStuckLock(out.body);
  }
}

/* The write itself is answered for by its own status; the order just stays locked until the lease runs out, and a
   colleague who cannot save it should be told why rather than left guessing (owner 2026-12-24). */
const withStuckLock = (body: unknown): unknown => ({
  ...(body && typeof body === "object" ? body : {}),
  mcpNote: "The order stays locked for up to a minute; it unlocks by itself.",
});

const leaseProblem = (status: number, body: unknown): string => {
  const b = (body ?? {}) as { error?: unknown; message?: unknown; reason?: unknown };
  const code = String(b.error ?? "");
  if (code === "so_edit_lease_conflict") return LEASE_HELD;
  if (code.includes("version")) return LEASE_MOVED;
  const said = [b.message, b.reason, b.error].find((x) => typeof x === "string" && x !== "");
  return status < 500 && said ? `Not done: the ERP would not open this sales order for changes: ${String(said)}` : LEASE_REFUSED;
};

/** The one line about a lock that would not come back, or "". */
export const stuckLockNote = (body: unknown): string => {
  const note = (body as { mcpNote?: unknown } | null)?.mcpNote;
  return typeof note === "string" && note ? ` ${note}` : "";
};

/** The sales-order line routes demand the order's edit lock; the confirm reserves one around the call and gives it back (owner 2026-12-24). */
/* The order route answers {salesOrder, items, pwpCodes}, so the version is under salesOrder, which is where the
   ERP's own screen reads it (so-versioned-mutation.ts). Reading the top level found 0 every time and refused every
   approved photo, so the shape is asserted here rather than assumed (owner 2026-12-24). */
export function soVersionOf(value: unknown): number | null {
  const body = (value ?? {}) as { salesOrder?: { version?: unknown } | null; version?: unknown };
  const raw = Number(body.salesOrder?.version ?? body.version ?? 0);
  return Number.isInteger(raw) && raw >= 1 ? raw : null;
}

/**
 * Run one line write under the order's lock. `order` is the order the confirm just read and checked the card against,
 * so an order that moved after that check is refused by the lock's own version compare; null reads it here.
 */
export async function writeHoldingTheLock(
  deps: RouteWriteDeps,
  a: { rowId: string; path: string; company: string | null; order: unknown },
  run: (lease: string) => Promise<{ status: number; body: unknown }>,
): Promise<{ status: number; body: unknown } | { problem: string; status: number }> {
  const docNo = soDocOf(a.path);
  if (!docNo) return { problem: "That change cannot be done through the AI.", status: 400 };
  const isOrder = !!(a.order as { salesOrder?: unknown } | null)?.salesOrder;
  let version = isOrder ? soVersionOf(a.order) : null;
  if (version === null) {
    const order = await deps.read(`${SO_BASE}/${encodeURIComponent(docNo)}`, a.company);
    if (!order.ok) return { problem: "Not done: the order could not be read as you any more.", status: order.status };
    version = soVersionOf(order.value);
  }
  if (version === null) return { problem: "Not done: the order did not say which version it is on.", status: 409 };
  return await withSoLineLease(deps, { rowId: a.rowId, docNo, company: a.company, version }, run);
}
