import { useState } from "react";
import { Button } from "../../components/Button";
import { ListSkeleton } from "../../components/Skeleton";
import { useQuery } from "../../hooks/useQuery";
import { api } from "../../api/client";
import { formatDate } from "../../lib/utils";

const PAGE = 100;

type Page = { rows: Array<{ what: string; reason: string | null; at: string | null; older: boolean }>; more: boolean };

/** Everything of one transfer that was not delivered and nobody has dealt with yet, newest first, one page at a time. */
export function FailureList({ name, label }: { name: string; label: string }) {
  const [offset, setOffset] = useState(0);
  const path = `/api/admin/health/queues/${name}/failures?offset=${offset}`;
  const q = useQuery<Page>(path, () => api.get(path), [path]);
  return (
    <div className="mt-2 rounded-md border border-border bg-surface-dim px-3 py-2" role="region" aria-label={`Not delivered: ${label}`}>
      {q.loading && !q.data ? (
        <ListSkeleton rows={3} />
      ) : q.error || !q.data ? (
        <div className="text-[12px] text-err">Could not load the list: {q.error ?? "no answer"}</div>
      ) : (
        <ul className="max-h-80 space-y-1.5 overflow-y-auto">
          {q.data.rows.map((r, i) => (
            <li key={`${offset + i}`} className="break-words text-[12px] text-ink">
              <span className="font-semibold">{r.what}</span>{" "}
              <span className="text-ink-muted">
                {formatDate(r.at)}
                {r.older ? " (older)" : ""}: {r.reason ?? "no reason recorded"}
              </span>
            </li>
          ))}
        </ul>
      )}
      {q.data && (offset > 0 || q.data.more) && (
        <div className="mt-2 flex items-center gap-2">
          <Button variant="secondary" disabled={offset === 0} onClick={() => setOffset(offset - PAGE)}>Newer</Button>
          <Button variant="secondary" disabled={!q.data.more} onClick={() => setOffset(offset + PAGE)}>Older</Button>
          <span className="text-[11.5px] text-ink-muted">{offset + 1} to {offset + q.data.rows.length}</span>
        </div>
      )}
    </div>
  );
}
