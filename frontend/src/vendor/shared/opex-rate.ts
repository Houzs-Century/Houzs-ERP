// ----------------------------------------------------------------------------
// opex-rate — the rate of a month's operating and logistics on orders, for a
// company that is billed for them (owner 2026-12-29: 「应该是用percentage的16%，
// above 400k 14%」): one of its sales excluding service, and a second for the
// whole of a month in which it sells more than an amount. The Department P&L's
// Performance (department-opex.ts), the Performance P&L (acc/performance-pnl.ts)
// and the Forecast's by place (forecast-places.ts) take a month's rate here.
// ----------------------------------------------------------------------------

/** The rates, in basis points of the sales excluding service; `above`: the one a whole month takes once the company sells more
    than `sen` in it, null where there is one rate whatever the month sold. */
export type OpexRate = { rateBp: number; above: { sen: number; bp: number } | null };

/** Whether a month in which the company sold `companySen` excluding service takes the second rate. */
export const atSecondRate = ({ above }: Pick<OpexRate, 'above'>, companySen: number): boolean => above !== null && companySen > above.sen;

/** The rate of such a month, in basis points. */
export const opexRateBp = (r: OpexRate, companySen: number): number => (atSecondRate(r, companySen) ? r.above!.bp : r.rateBp);

/** Whether the rates charge anything; at 0% with no second one the bills stand as booked. */
export const chargesOpex = ({ rateBp, above }: OpexRate): boolean => rateBp > 0 || above !== null;
