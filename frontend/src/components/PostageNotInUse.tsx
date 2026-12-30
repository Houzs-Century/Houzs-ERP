/** What an old link to a postage page shows while postage by SPX is turned off. */
export function PostageNotInUse() {
  return (
    <div className="mx-auto mt-16 max-w-sm rounded-md border border-border bg-surface p-6 text-center text-[13px] text-ink-secondary">
      <strong className="mb-1 block text-[15px] text-ink">Not in use yet</strong>
      Postage by SPX is turned off. Ask IT if you need it.
    </div>
  );
}
