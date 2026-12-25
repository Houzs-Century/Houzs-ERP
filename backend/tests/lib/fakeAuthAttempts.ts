export type AttemptRow = { count: number; window_start: number };
export type AttemptStore = Map<string, AttemptRow>;

/** The auth_attempts statements of services/authAttempts.ts against a Map; undefined for any other SQL. */
export function runAttemptSql(store: AttemptStore, sql: string, args: readonly unknown[]): AttemptRow | null | undefined {
  if (!sql.includes("auth_attempts")) return undefined;
  const key = String(args[0]);
  if (sql.startsWith("INSERT")) {
    const now = Number(args[1]);
    const was = store.get(key);
    const row = !was || was.window_start <= Number(args[2]) ? { count: 1, window_start: now } : { ...was, count: was.count + 1 };
    store.set(key, row);
    return row;
  }
  if (sql.startsWith("UPDATE")) {
    const was = store.get(key);
    if (was && was.count > 0) store.set(key, { ...was, count: was.count - 1 });
    return null;
  }
  if (sql.startsWith("DELETE FROM auth_attempts WHERE key LIKE")) {
    for (const k of store.keys()) if (k.startsWith(key.slice(0, -1))) store.delete(k);
    return null;
  }
  if (sql.startsWith("DELETE FROM auth_attempts WHERE key")) {
    store.delete(key);
    return null;
  }
  throw new Error(`unexpected auth_attempts statement: ${sql}`);
}
