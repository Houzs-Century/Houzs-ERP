import type { RouteWriteDeps } from "./mcp-route-writes";

const SO_BASE = "/api/scm/mfg-sales-orders";

/** The sales order a line write is on, from the line route's own path. Null when the path is not one. */
export function soDocOf(path: string): string | null {
  const m = new RegExp(`^${SO_BASE}/([^/]+)/items/`).exec(path);
  return m ? decodeURIComponent(m[1] as string) : null;
}

/** A lock the AI took for one call: the person's own name is on it, and the id says which approval it came from. */
export const leaseTokenFor = (rowId: string, now: number): string => `so-lease-ai-${rowId}-${now}`;

export const LEASE_HELD = "Not done: someone has this sales order open for editing right now. Try again when they are finished.";
export const LEASE_MOVED = "Not done: the sales order changed while this was waiting. Read it again and propose again.";

type Out = { status: number; body: unknown };

/**
 * Run ONE sales-order line write holding the order's edit lock, which those routes demand of every writer, the
 * ERP's own screen included (owner 2026-12-24). Three armed calls, the same three the screen makes: reserve the
 * lock on the version just read, do the write, release the lock. The release runs even when the write throws, so
 * a refused photo does not leave a colleague locked out; a release that itself fails is reported, never swallowed,
 * because a lock nobody holds is one nobody can take.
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
  const taken = await patch(`${a.rowId}#lease`, { version: a.version, reserveLineWrites: true, lineWriteLeaseToken: lease });
  if (taken.status === 409) return { problem: leaseProblem(taken.body), status: 409 };
  if (taken.status < 200 || taken.status >= 300) return { problem: LEASE_HELD, status: taken.status };
  try {
    return await run(lease);
  } finally {
    await patch(`${a.rowId}#release`, { version: a.version, completeLineWrites: true, lineWriteLeaseToken: lease }).catch(() => undefined);
  }
}

const leaseProblem = (body: unknown): string => (String((body as { error?: unknown } | null)?.error ?? "").includes("version") ? LEASE_MOVED : LEASE_HELD);
