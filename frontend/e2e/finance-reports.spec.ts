import { test, expect } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import {
  apiLogin,
  credsConfigured,
  isSkippableStagingError,
  missingCredentialsMaySkip,
  STAGING_API_URL,
  stagingProofRequired,
} from "./fixtures";

/* PR #6749: staging holds a copy of the books and this repository is public, so no trace is kept and a check
   names what disagrees, never the figures. */
test.use({ trace: "off", screenshot: "off", video: "off" });

type Period = {
  from: string;
  to: string;
  actual: { netProfitSen: number } | null;
  cashFlow: { inSen: number; closingSen: number } | null;
};
type CashFlow = { columns: Array<{ code: string }>; totals: { closing: Record<string, number>; closingTotalSen: number } };

const readerFor =
  (request: APIRequestContext, token: string, companyId: number) =>
  async <T>(path: string): Promise<T> => {
    const started = Date.now();
    const res = await request.get(`${STAGING_API_URL}/api/${path}`, {
      headers: { authorization: `Bearer ${token}`, "X-Company-Id": String(companyId) },
      timeout: 60_000,
    });
    const answer = await res.text();
    console.log(`company ${companyId} ${path}: ${res.status()} in ${Date.now() - started} ms, ${answer.length} characters`);
    expect(res.status(), `company ${companyId} ${path}`).toBe(200);
    return JSON.parse(answer) as T;
  };

const agree = (what: string, a: number | undefined, b: number | undefined): void =>
  expect(a !== undefined && a === b, what).toBe(true);

test.describe("finance reports", () => {
  test.beforeEach(() => {
    test.skip(
      missingCredentialsMaySkip(credsConfigured, stagingProofRequired),
      "Staging credentials not configured — set STAGING_E2E_EMAIL / STAGING_E2E_PASSWORD.",
    );
  });

  test("the statements answer and agree with one another, for each company", async ({ request }) => {
    test.setTimeout(300_000);
    let token: string;
    try {
      token = await apiLogin(request);
    } catch (e) {
      if (isSkippableStagingError(e)) {
        test.skip(true, e.message);
        return;
      }
      throw e;
    }

    const { companies } = await readerFor(request, token, 1)<{ companies: Array<{ id: number }> }>("companies");
    expect(companies.length).toBeGreaterThan(0);

    for (const { id } of companies) {
      const read = readerFor(request, token, id);
      const { periods } = await read<{ periods: Period[] }>("scm/accounting/dashboard?granularity=month&periods=12");
      const month = periods.filter((p) => p.cashFlow !== null && p.cashFlow.inSen > 0).at(-1);
      if (!month) continue;
      const range = `from=${month.from}&to=${month.to}`;

      const trial = await read<{ balances: Array<{ account_code: string; balance_sen: number }> }>(`scm/accounting/balances?asOf=${month.to}`);
      const balanceOf = new Map(trial.balances.map((b) => [b.account_code, b.balance_sen]));
      const cash = await read<CashFlow>(`scm/accounting/reports/receipts-payments?${range}`);
      const banks = cash.columns.map((c) => c.code).filter((code) => balanceOf.has(code));
      expect(banks.length).toBeGreaterThan(0);
      for (const code of banks) agree(`company ${id}: ${code} closes the same in the Cash Flow and the Trial Balance`, cash.totals.closing[code], balanceOf.get(code));
      agree(`company ${id}: the Dashboard's and the Cash Flow's closing`, month.cashFlow?.closingSen, cash.totals.closingTotalSen);

      const pnl = await read<{ totals: { netProfitSen: number } }>(`scm/accounting/reports/pnl?${range}`);
      agree(`company ${id}: the Dashboard's and the P&L's net profit`, month.actual?.netProfitSen, pnl.totals.netProfitSen);
      await read(`scm/accounting/reports/balance-sheet?asOf=${month.to}`);

      const ledger = await read<{ blocks: Array<{ code: string; closingSen: number }> }>(`scm/accounting/gl/ledger?${range}&accounts=${banks.join(",")}`);
      expect(ledger.blocks.length).toBeGreaterThan(0);
      for (const b of ledger.blocks) agree(`company ${id}: ${b.code} closes the same in the General Ledger and the Trial Balance`, b.closingSen, balanceOf.get(b.code));
    }
  });
});
