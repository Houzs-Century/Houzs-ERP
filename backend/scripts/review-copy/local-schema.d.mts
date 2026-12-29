import type { Sql } from "postgres";

export function buildLocalSchema(sql: Sql): Promise<{ failed: { label: string; stmt: string; path: string; why: string }[] }>;
