type Read = {
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  errorUpdateCount: number;
  refetch: () => unknown;
};

export type ReadState = { loading: boolean; failed: boolean; retrying: boolean; retry: () => void };

const didFail = (q: Read) => q.isError || (q.isLoading && q.errorUpdateCount > 0);

/** What a phone screen shows for the reads it waits for. A read that failed stays "failed" while Retry asks for it
 *  again, so the message keeps its place instead of going back to "Loading…". */
export function readStateOf(...reads: Read[]): ReadState {
  const bad = reads.filter(didFail);
  const loading = reads.some((q) => q.isLoading && !didFail(q));
  return {
    loading,
    failed: !loading && bad.length > 0,
    retrying: bad.some((q) => q.isFetching),
    retry: () => bad.forEach((q) => void q.refetch()),
  };
}

/** Says what did not load, with a Retry button under it. The screen gives the box around it. */
export function PhoneRetry({ text, retrying, onRetry }: { text: string; retrying: boolean; onRetry: () => void }) {
  return (
    <>
      <div role="alert" className="text-err">{text}</div>
      <button type="button" className="btn-ghost" style={{ marginTop: 12 }} disabled={retrying} onClick={onRetry}>
        {retrying ? "Retrying…" : "Retry"}
      </button>
    </>
  );
}
