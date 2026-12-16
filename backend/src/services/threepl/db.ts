import type { Sql } from "postgres";
import type { Env } from "../../types";
import { getSql, resolveDatabaseUrl } from "../../db/pg";

export type Row = Record<string, unknown>;

/** The 3PL pages' own database handle: plain statements with numbered binds, and one transaction door. */
export interface Db {
  query<T extends Row = Row>(text: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
}

/** Wrap a postgres.js client (or a transaction of one) as a Db. */
export function wrapSql(sql: Sql): Db {
  return {
    async query<T extends Row = Row>(text: string, params: unknown[] = []): Promise<T[]> {
      const rows = await sql.unsafe(text, params as never[]);
      return [...rows] as unknown as T[];
    },
    async tx<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
      return (await sql.begin((t) => fn(wrapSql(t as unknown as Sql)))) as T;
    },
  };
}

export const dbFor = (env: Env): Db => wrapSql(getSql(resolveDatabaseUrl(env)));

export const str = (v: unknown): string => (v == null ? "" : String(v));
export const strOrNull = (v: unknown): string | null => (v == null || v === "" ? null : String(v));
export const int = (v: unknown): number => (v == null ? 0 : Number(v) || 0);
export const bool = (v: unknown): boolean => v === true || v === "t" || v === "true" || v === 1;
export const first = <T>(rows: T[]): T | undefined => rows[0];
