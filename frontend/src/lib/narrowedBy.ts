/** The rows of a table once the other table has a pick: `byPick` holds one row list per picked value. A report cached
 *  before it carried `byPick` has none, and then the table stays whole instead of going empty. */
export function narrowedBy<T>(all: T[], byPick: Record<string, T[]> | undefined, pick: string | null): T[] {
  return pick === null || byPick === undefined ? all : byPick[pick] ?? [];
}
