// Types for slow-routes.mjs, which stays plain ESM so the node report
// (check-slow-routes.mjs) and the Worker's GET /api/admin/health/perf
// (src/routes/systemHealthPerf.ts) ask Analytics Engine one way.

export const SLOW_MS: number;

export function routeSql(days: number, limit: number): string;
export function writeRouteCompanySql(days: number, limit: number): string;
export function totalsSql(days: number): string;
export function egressSql(days: number, limit: number): string;

export type AeRow = Record<string, unknown> & { n: number; points: number; p95: number; over_slow: number };
export type AeAnswer =
  | { kind: "ok"; rows: AeRow[] }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string };
export function readAeAnswer(status: number, bodyText: string): AeAnswer;

export interface RouteLine {
  method: string;
  route: string;
  company?: string;
  n: number;
  p50: string;
  p95: string;
  p99: string;
  max: string;
  "over3s%": string;
  total_s: string;
  db_ms: string;
  db_n: string;
}
export function routeLines(rows: AeRow[]): RouteLine[];

export interface HostLine {
  host: string;
  n: number;
  failures: number;
  avg: string;
  max: string;
}
export function egressLines(rows: AeRow[]): HostLine[];
