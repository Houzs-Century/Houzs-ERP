export type QuotaItem = { counter: string; units: number; cap: number };

export type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };

export async function reserveQuota(sb: RpcClient, items: QuotaItem[]): Promise<boolean> {
  const { data, error } = await sb.rpc('reserve_api_quota', {
    p_counters: items.map((i) => i.counter),
    p_units: items.map((i) => i.units),
    p_caps: items.map((i) => i.cap),
  });
  return !error && data === true;
}

const pacificDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });

export function pacificPeriods(now: Date): { day: string; month: string } {
  const day = pacificDate.format(now);
  return { day, month: day.slice(0, 7) };
}

const GOOGLE_MATRIX_MONTH_CAP = 9000;
const GOOGLE_MATRIX_DAY_CAP = 320;

const matrixItems = (elements: number, { day, month }: { day: string; month: string }): QuotaItem[] => [
  { counter: `google_matrix:month:${month}`, units: elements, cap: GOOGLE_MATRIX_MONTH_CAP },
  { counter: `google_matrix:day:${day}`, units: elements, cap: GOOGLE_MATRIX_DAY_CAP },
];

export function googleMatrixReserve(sb: RpcClient, elements: number, now: Date): Promise<boolean> {
  return reserveQuota(sb, matrixItems(elements, pacificPeriods(now)));
}

const ROUTE_LEGS_DAY_CAP = 200;

/** Room in the shared matrix allowance for the Last Mile road distances, which may use at most 200 of the day's 320
 *  so opening the board cannot stop the trip planners. */
export function routeLegsReserve(sb: RpcClient, elements: number, now: Date): Promise<boolean> {
  const periods = pacificPeriods(now);
  return reserveQuota(sb, [...matrixItems(elements, periods), { counter: `route_legs:day:${periods.day}`, units: elements, cap: ROUTE_LEGS_DAY_CAP }]);
}
