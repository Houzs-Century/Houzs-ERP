import { useCallback, useEffect, useRef, useState } from 'react';
import { authedFetch } from './authed-fetch';
import { useDebouncedValue } from './hooks';

/* The account each line of a read bill starts with, learned from the same
   vendor's saved bills (owner 2026-12-07, 先改科目; backend
   acc/line-account-memory.ts). Only lines a read or a request filled take
   suggestions (`filled`), asked then and again whenever the supplier or payee
   changes, because the reader often cannot name the supplier itself. A line
   whose account a person picked (`picked`) is never changed again, a line
   typed by hand never is, and a line with no suggestion keeps what it has. */

export type AccountVendor = { supplierId: string | null; payeeName: string | null };

const PAYEE_SETTLE_MS = 400;

const vendorKey = (v: AccountVendor | null): string => {
  const payee = v?.payeeName?.trim() ?? '';
  return v && (v.supplierId || payee) ? JSON.stringify([v.supplierId || null, payee || null]) : '';
};

/**
 * @param vendor null while the form takes no suggestions (an edit, a copy, a payment).
 * @param openedFilled the lines a read or a request filled before the form opened; [] for none.
 * @returns `filled(rids)` after a read replaces the lines; `picked(rid)` when a person picks an account.
 */
export function useLineAccountSuggestions<R extends string | number>(
  vendor: AccountVendor | null,
  lines: ReadonlyArray<{ rid: R; description: string }>,
  apply: (byRid: ReadonlyMap<R, string>) => void,
  openedFilled: readonly R[],
): { filled: (rids: readonly R[]) => void; picked: (rid: R) => void } {
  const settledKey = useDebouncedValue(vendorKey(vendor), PAYEE_SETTLE_MS);

  const candidates = useRef(new Set<R>(openedFilled));
  const [round, setRound] = useState(0);
  const latestLines = useRef(lines);
  const latestApply = useRef(apply);
  useEffect(() => { latestLines.current = lines; latestApply.current = apply; });
  const asking = useRef(0);

  useEffect(() => {
    if (settledKey === '') return;
    const asked = latestLines.current.filter((l) => candidates.current.has(l.rid));
    if (asked.length === 0) return;
    const [supplierId, payeeName] = JSON.parse(settledKey) as [string | null, string | null];
    const mine = ++asking.current;
    void (async () => {
      try {
        const res = await authedFetch<{ accounts: Array<string | null> }>('/payment-vouchers/line-accounts', {
          method: 'POST',
          body: JSON.stringify({ supplierId, payeeName, descriptions: asked.map((l) => l.description) }),
        });
        if (mine !== asking.current) return;
        const byRid = new Map<R, string>();
        asked.forEach((l, i) => {
          const account = res.accounts[i];
          if (account && candidates.current.has(l.rid)) byRid.set(l.rid, account);
        });
        if (byRid.size > 0) latestApply.current(byRid);
      } catch {
        // silent-write-ok: a READ sent as POST (the descriptions ride in the
        // body). A failed suggestion leaves every line's account as it was,
        // which is what the person sees and checks before saving.
      }
    })();
  }, [settledKey, round]);

  return {
    filled: useCallback((rids: readonly R[]) => { candidates.current = new Set(rids); setRound((n) => n + 1); }, []),
    picked: useCallback((rid: R) => { candidates.current.delete(rid); }, []),
  };
}
