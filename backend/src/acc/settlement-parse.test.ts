
import { describe, it, expect } from 'vitest';
import { cardTotalsOf, parseStatement, splitCsvLine, toSen, toIsoDate, type ParseConfig, type ParsedRow } from './settlement-parse';

const CSV = (...lines: string[]) => lines.join('\n');

const baseCfg = (over: Partial<ParseConfig> = {}): ParseConfig => ({
  code: 'MBB',
  statement_format: 'CSV',
  fee_method: 'stated',
  column_map: { date: 'Txn Date', ref: 'Approval Code', gross: 'Gross', fee: 'MDR' },
  ...over,
});

describe('the mechanical readers', () => {
  it('splitCsvLine keeps a quoted comma inside its own field', () => {
    expect(splitCsvLine('2026-08-01,"HOUZS SDN BHD, KL",100.00')).toEqual(['2026-08-01', 'HOUZS SDN BHD, KL', '100.00']);
    expect(splitCsvLine('a,"say ""hi""",b')).toEqual(['a', 'say "hi"', 'b']);
  });

  it('toSen reads the shapes statements actually print, and refuses the rest', () => {
    expect(toSen('1,234.56')).toBe(123456);
    expect(toSen('RM 20.00')).toBe(2000);
    expect(toSen('(15.00)')).toBe(-1500);
    expect(toSen('15.00-')).toBe(-1500);
    expect(toSen('-15.00')).toBe(-1500);
    expect(toSen('0.07')).toBe(7);
    expect(toSen('n/a')).toBeNull();
    expect(toSen('')).toBeNull();
  });

  it('toIsoDate reads DD/MM/YYYY and ISO, refuses an impossible date', () => {
    expect(toIsoDate('01/08/2026')).toBe('2026-08-01');
    expect(toIsoDate('2026-08-01')).toBe('2026-08-01');
    expect(toIsoDate('32/08/2026')).toBeNull();
    expect(toIsoDate('August 1')).toBeNull();
  });
});

describe('parseStatement — refusals are loud and name what is wrong', () => {
  it('an acquirer whose 决定4 config is missing cannot accept an upload at all', () => {
    const noFormat = parseStatement(baseCfg({ statement_format: null }), CSV('a,b', '1,2'));
    expect(noFormat).toMatchObject({ ok: false });
    expect((noFormat as { reason: string }).reason).toMatch(/statement format/i);

    const noMap = parseStatement(baseCfg({ column_map: null }), CSV('a,b', '1,2'));
    expect((noMap as { reason: string }).reason).toMatch(/file layout/i);

    const noFee = parseStatement(baseCfg({ fee_method: null }), CSV('a,b', '1,2'));
    expect((noFee as { reason: string }).reason).toMatch(/fee method/i);
  });

  it('a PDF-only acquirer is told to export CSV, not fed to the CSV reader', () => {
    const r = parseStatement(baseCfg({ statement_format: 'PDF' }), CSV('x', 'y'));
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/PDF/);
  });

  it('the WRONG FILE is refused by name — never a clean screen with zero rows', () => {
    const r = parseStatement(baseCfg(), CSV('Date,Amount', '2026-08-01,10.00'));
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/Txn Date/);
    expect((r as { reason: string }).reason).toMatch(/The file starts: Date, Amount/);
  });

  it('a file Excel re-saved (with a BOM) still reads', () => {
    const r = parseStatement(baseCfg(), `﻿${CSV(
      'Txn Date,Approval Code,Gross,MDR',
      '01/08/2026,A1,1000.00,15.00',
    )}`);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toHaveLength(1);
  });

  it('every refusal survives the frontend error humaniser', () => {
    const swallowed = /violates|constraint|null value|column|relation|syntax|PGRST|error_code|\b\d{5}\b/i;
    const refusals = [
      parseStatement(baseCfg({ statement_format: null }), 'x'),
      parseStatement(baseCfg({ column_map: null }), 'x'),
      parseStatement(baseCfg({ fee_method: null }), 'x'),
      parseStatement(baseCfg({ statement_format: 'PDF' }), 'x'),
      parseStatement(baseCfg(), CSV('Invoice No,Customer,Total', 'INV-1,Ah Seng,250.00')),
      parseStatement(baseCfg(), CSV('Txn Date,Approval Code,Gross,MDR', 'yesterday,A1,1.00,0.10')),
    ];
    for (const r of refusals) {
      expect(r.ok).toBe(false);
      const { reason } = r as { reason: string };
      expect(reason.length).toBeLessThan(200);
      expect(swallowed.test(reason)).toBe(false);
    }
  });

  it('a header-only file is a failure, not an empty day', () => {
    const r = parseStatement(baseCfg(), CSV('Txn Date,Approval Code,Gross,MDR'));
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/empty|No transaction lines/i);
  });

  it('a totals row with a readable amount is skipped and counted, not refused', () => {
    const r = parseStatement(baseCfg(), CSV(
      'Txn Date,Approval Code,Card,Gross,MDR',
      '01/08/2026,A1,VISA ****1234,1000.00,15.00',
      ',,TOTAL,1000.00,15.00',
    ));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toHaveLength(1);
    expect(r.skippedLines).toBe(1);
    expect(r.grossSen).toBe(100000);
  });

  it('a file whose rows are all furniture is still refused, not shown empty', () => {
    const r = parseStatement(baseCfg(), CSV(
      'Txn Date,Approval Code,Gross,MDR',
      'yesterday,A1,1000.00,15.00',
    ));
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/No transaction lines/i);
  });

  it('an unreadable amount stops the parse and names the line', () => {
    const r = parseStatement(baseCfg(), CSV(
      'Txn Date,Approval Code,Gross,MDR',
      '01/08/2026,A1,100.00,2.00',
      '02/08/2026,A2,oops,2.00',
    ));
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/Line 3/);
  });

  it('a net larger than the gross means the file is being read wrong, and says so', () => {
    const r = parseStatement(
      baseCfg({ fee_method: 'gross-minus-net', column_map: { date: 'Txn Date', gross: 'Gross', net: 'Net' } }),
      CSV('Txn Date,Gross,Net', '01/08/2026,100.00,110.00'),
    );
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/larger than the gross/);
  });
});

describe('parseStatement — the three fee methods', () => {
  it('stated: the fee column is the fee, and the totals are the file', () => {
    const r = parseStatement(baseCfg(), CSV(
      'Txn Date,Approval Code,Gross,MDR',
      '01/08/2026,A1,1000.00,15.00',
      '02/08/2026,A2,"2,000.00",30.00',
      ',,,',
    ));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toHaveLength(2);
    expect(r.skippedLines).toBe(1);
    expect(r.rows[0]).toMatchObject({ lineNo: 2, txnDate: '2026-08-01', ref: 'A1', grossSen: 100000, feeSen: 1500, netSen: 98500 });
    expect(r.grossSen).toBe(300000);
    expect(r.feeSen).toBe(4500);
    expect(r.netSen).toBe(295500);
    expect(r.periodFrom).toBe('2026-08-01');
    expect(r.periodTo).toBe('2026-08-02');
  });

  it('gross-minus-net: the fee is what did not arrive', () => {
    const r = parseStatement(
      baseCfg({ fee_method: 'gross-minus-net', column_map: { date: 'Date', gross: 'Gross', net: 'Net Credited' } }),
      CSV('Date,Gross,Net Credited', '01/08/2026,1000.00,985.00'),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows[0]).toMatchObject({ grossSen: 100000, feeSen: 1500, netSen: 98500 });
  });

  it('prorated-summary: the spread fees sum EXACTLY to the total charged', () => {
    const cfg = baseCfg({ fee_method: 'prorated-summary', column_map: { date: 'Date', gross: 'Gross' }, summaryFeeSen: 1000 });
    const r = parseStatement(cfg, CSV('Date,Gross', '01/08/2026,33.33', '01/08/2026,33.33', '01/08/2026,33.34'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows.reduce((s, x) => s + x.feeSen, 0)).toBe(1000);
    expect(r.feeSen).toBe(1000);
    expect(r.netSen).toBe(r.grossSen - 1000);
  });

  it('prorated-summary without the total is refused, not guessed at zero', () => {
    const cfg = baseCfg({ fee_method: 'prorated-summary', column_map: { date: 'Date', gross: 'Gross' } });
    const r = parseStatement(cfg, CSV('Date,Gross', '01/08/2026,10.00'));
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/total/i);
  });
});

describe('parseStatement — the real terminal statements', () => {
  const MAYBANK = [
    'MERCHANT NO:,00000000000,,,TRADING NAME:,DEMO',
    'SUMMARY',
    'TRANSACTION TYPE,,,,,TRXN AMOUNT,MDR/INCENTIVE,LATE FEE,,AMOUNT PAYABLE',
    'SALES & MANUAL POSTINGS,,,,,5700.00,-256.50,0.00,,5443.50',
    ',,,,,,,,TOTAL AMOUNT PAYABLE,5443.50',
    'TERMINAL ID:,00071213960',
    'DATE,BATCH,INVOICE/AUTHO,CARD NUMBER,TENURE/CASHOUT*,TRXN AMOUNT,MDR,LATE FEE,MDR(%),INTERCHANGE FEE,TRXN NET',
    '05-Jun,68035,454919,4293-20xx-xxxx-4789,12,5700.00,256.500000,0.000000,4.50,="0.6%",5443.500000',
    ',,,Batch Total,1,5700.00,256.500000,0.000000,,,5443.500000',
    '*Cash Out Description Code:  CP - Cash Out Purchase Amount  CO - Cash Out Withdrawal Amount',
  ].join('\n');

  const maybankCfg = (over: Partial<ParseConfig> = {}): ParseConfig => ({
    code: 'MBB', statement_format: 'CSV', fee_method: 'stated',
    column_map: { date: 'DATE', ref: 'INVOICE/AUTHO', gross: 'TRXN AMOUNT', fee: 'MDR', net: 'TRXN NET' },
    ...over,
  });

  it('finds the headings on line 7, under the merchant and summary preamble', () => {
    const r = parseStatement(maybankCfg({ statementMonth: '2026-06' }), MAYBANK);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ txnDate: '2026-06-05', ref: '454919', grossSen: 570000, feeSen: 25650, netSen: 544350 });
    expect(r.skippedLines).toBe(8);
  });

  it('a date with no year in the file is REFUSED until the month is given', () => {
    const r = parseStatement(maybankCfg(), MAYBANK);
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/without a year/);
    expect((r as { reason: string }).reason).toMatch(/05-Jun/);
  });

  it('reads a file holding several MERCHANT blocks, each with its own summary', () => {
    const twoMerchants = [
      'MERCHANT NO:,00005407101,,,TRADING NAME:,DEMO',
      'SUMMARY',
      'TRANSACTION TYPE,,,,ITEMS,TRXN AMOUNT,MDR,LATE FEE,,TRXN NET',
      'SALES,HLB CARD,VISA CARD,,2,2394.00,21.546000,0.000000,,2372.454000',
      'TERMINAL ID:,00099423076',
      'DATE,BATCH,INVOICE/AUTHO,CARD NUMBER,TENURE/CASHOUT*,TRXN AMOUNT,MDR,LATE FEE,MDR(%),INTERCHANGE FEE,TRXN NET',
      '16-Aug,64265,663554,4902-82xx-xxxx-2474,  ,1800.00,16.200000,0.000000,0.90,="0.6%",1783.800000',
      ',,,Batch Total,1,1800.00,16.200000,0.000000,,,1783.800000',
      'MERCHANT NO:,00005407119,,,TRADING NAME:,DEMO',
      'SUMMARY',
      'SALES & MANUAL POSTINGS,,,,,3500.00,-14.00,0.00,,3486.00',
      'SALES,NON-HLB CARDS,MyDebit,,1,3500.00,14.000000,0.000000,,3486.000000',
      'TERMINAL ID:,00099423082',
      'DATE,BATCH,INVOICE/AUTHO,CARD NUMBER,TENURE/CASHOUT*,TRXN AMOUNT,MDR,LATE FEE,MDR(%),INTERCHANGE FEE,TRXN NET',
      '16-Aug,57578,448433,5509-89xx-xxxx-5679,  ,3500.00,14.000000,0.000000,0.40,="RM0.37+0.001%",3486.000000',
    ].join('\n');
    const r = parseStatement(maybankCfg({ statementMonth: '2026-08' }), twoMerchants);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows.map((x) => x.ref)).toEqual(['663554', '448433']);
    expect(r.grossSen).toBe(180000 + 350000);
    expect(r.skippedLines).toBeGreaterThan(0);
  });

  it('a dateless year still stops the upload even among all that furniture', () => {
    const r = parseStatement(maybankCfg(), [
      'MERCHANT NO:,00005407101,,,TRADING NAME:,DEMO',
      'SALES & MANUAL POSTINGS,,,,,3500.00,-14.00,0.00,,3486.00',
      'DATE,BATCH,INVOICE/AUTHO,CARD NUMBER,TENURE/CASHOUT*,TRXN AMOUNT,MDR,LATE FEE,MDR(%),INTERCHANGE FEE,TRXN NET',
      '16-Aug,64265,663554,4902-82xx-xxxx-2474,  ,1800.00,16.200000,0.000000,0.90,="0.6%",1783.800000',
    ].join('\n'));
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/without a year/);
  });

  it("a second terminal's repeated heading row is a section break, not a transaction", () => {
    const twoTerminals = [
      MAYBANK,
      'TERMINAL ID:,00071213961',
      'DATE,BATCH,INVOICE/AUTHO,CARD NUMBER,TENURE/CASHOUT*,TRXN AMOUNT,MDR,LATE FEE,MDR(%),INTERCHANGE FEE,TRXN NET',
      '06-Jun,68036,454920,5412-30xx-xxxx-9001,,100.00,4.500000,0.000000,4.50,="0.6%",95.500000',
    ].join('\n');
    const r = parseStatement(maybankCfg({ statementMonth: '2026-06' }), twoTerminals);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows.map((x) => x.ref)).toEqual(['454919', '454920']);
  });

  it("GHL's export reads, apostrophe-guarded ids and all — and it HAS a unique id", () => {
    const r = parseStatement({
      code: 'GHL', statement_format: 'CSV', fee_method: 'stated',
      column_map: { date: 'tx_create_date', ref: 'gateway_tx_id', gross: 'tx_amount', fee: 'merchant_mdr_amount', net: 'net_amount' },
    }, [
      'tx_create_date,gateway_tx_id,mah_ref,product_itemname,tx_code_true,terminal_id,currency_code,currency_tx_amount,tx_amount,merchant_mdr_amount,product_commission_amount,vat_amount,net_amount',
      "2026-06-02 18:38:24.0,'615318040666,'VIPP0000040666000010,VISA - IPP12/VISA-EDC-IPP12,PAYMENT,66043062,MYR,,2865.0000,-114.6000,0.0000,0.0000,2750.4000",
    ].join('\n'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows[0]).toMatchObject({ txnDate: '2026-06-02', ref: '615318040666', grossSen: 286500, feeSen: 11460, netSen: 275040 });
  });
});

describe('parseStatement — the rate-not-amount trap', () => {
  const STATEMENT = [
    '"Sett_date","Trans_date","Card_no","Card_type","Trans_amt","Sett_amt","MDR","Approval_code"',
    '"17062026","17062026","483551XXXXXX2436","VISA","945.00","936.97","0.85","005628"',
    '"17062026","17062026","468786XXXXXX1367","VISA","3,240.00","3,212.46","0.85","042628"',
  ].join('\n');

  it('reads DDMMYYYY dates and derives the fee from gross minus net', () => {
    const r = parseStatement({
      code: 'PBB', statement_format: 'CSV', fee_method: 'gross-minus-net',
      column_map: { date: 'Trans_date', ref: 'Approval_code', gross: 'Trans_amt', net: 'Sett_amt' },
    }, STATEMENT);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows[0]).toMatchObject({ txnDate: '2026-06-17', ref: '005628', grossSen: 94500, feeSen: 803, netSen: 93697 });
    expect(r.feeSen).toBe(803 + 2754);
  });

  it('REFUSES the same file configured as a stated fee, because the arithmetic does not agree with the file', () => {
    const r = parseStatement({
      code: 'PBB', statement_format: 'CSV', fee_method: 'stated',
      column_map: { date: 'Trans_date', ref: 'Approval_code', gross: 'Trans_amt', fee: 'MDR', net: 'Sett_amt' },
    }, STATEMENT);
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/944\.15.*936\.97|936\.97/);
    expect((r as { reason: string }).reason).toMatch(/gross minus net/);
  });
});

describe('parseStatement — a charge that belongs to no transaction', () => {
  const AEON = [
    'SETTLEMENT DATE :,14/08/2026',
    'MERCHANT ID :,000458030215369',
    'DATE,TRANSACTION DESCRIPTION,CARD TYPE,CARD NUMBER,APP. CODE,GROSS AMOUNT (RM),MDR %,MDR AMOUNT (RM),NET AMOUNT (RM)',
    '14/08/2026,SALE PURCHASE,C,5522 28 ** **** 5492,R73811,6000,1.2,-72,5928',
    'SUB TOTAL :,1,,,,6000,,-72,5928',
    'SUBVENTION FEE :,,,,,,,,-254.16',
    'TOTAL NET PAYMENT (RM) :,5673.84',
  ].join('\n');

  const aeonCfg = (over: Partial<ParseConfig> = {}): ParseConfig => ({
    code: 'AEON', statement_format: 'CSV', fee_method: 'stated',
    column_map: {
      date: 'DATE', ref: 'APP. CODE', gross: 'GROSS AMOUNT (RM)',
      fee: 'MDR AMOUNT (RM)', net: 'NET AMOUNT (RM)',
    },
    ...over,
  });

  it('measures the charge the lines do not explain, rather than spreading or ignoring it', () => {
    const r = parseStatement(aeonCfg({ total_net_label: 'TOTAL NET PAYMENT (RM) :' }), AEON);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.netSen).toBe(592800);
    expect(r.statedNetSen).toBe(567384);
    expect(r.adjustmentSen).toBe(25416);
    expect(r.rows[0].netSen).toBe(592800);
  });

  it('reports no adjustment when the acquirer has no such row configured', () => {
    const r = parseStatement(aeonCfg(), AEON);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.statedNetSen).toBeNull();
    expect(r.adjustmentSen).toBe(0);
  });

  it('reads the line itself correctly — the negative fee and the approval code', () => {
    const r = parseStatement(aeonCfg(), AEON);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows[0]).toMatchObject({ txnDate: '2026-08-14', ref: 'R73811', grossSen: 600000, feeSen: 7200, netSen: 592800 });
  });

  it('reports zero when the statement pays exactly what its lines come to', () => {
    const clean = AEON.replace('SUBVENTION FEE :,,,,,,,,-254.16\n', '').replace('5673.84', '5928');
    const r = parseStatement(aeonCfg({ total_net_label: 'TOTAL NET PAYMENT (RM) :' }), clean);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.adjustmentSen).toBe(0);
  });
});

describe('parseStatement — a fee stated once, in the statement summary', () => {
  const MAYBANK = [
    'Credit Card Transactions',
    'Report Type  :, DVS04A',
    'Merchant No.,:, 027032409997',
    'Card Number,,Amount,,Tran Date,,Auth Code,,Tran ID,,Reference No,,Terminal No.,,Card Type.,,Interchange Fee,',
    '429320******3105,,2300.00,,14/08/26,,861777,,40,,000246,,38210103,,VISA CR LOCAL,,13.80,',
    'Total Amount,:,2300.00,,Items,:,1',
    'TOTAL,,,,0.00,,0.00,,0.00,,0.00',
    ',,,,Gross Amt,,CashBack Amt,,Total After CashBack,,Disc Rate,,Disc. Amt,,Net Amount,,Trnx Count,,Interchange Fee',
    'TOTAL,,,,+2300.00,,+0.00,,+0.00,,,,+23.00,,+2277.00,,1,,+13.80',
  ].join('\n');

  const mbbCfg = (over: Partial<ParseConfig> = {}): ParseConfig => ({
    code: 'MBB', statement_format: 'CSV', fee_method: 'prorated-summary',
    column_map: { date: 'Tran Date', ref: 'Auth Code', gross: 'Amount' },
    summary_totals: { rowLabel: 'TOTAL', fee: 'Disc. Amt', net: 'Net Amount' },
    ...over,
  });

  it('reads the fee off the summary row and spreads it, without the operator typing it', () => {
    const r = parseStatement(mbbCfg(), MAYBANK);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ txnDate: '2026-08-14', ref: '861777', grossSen: 230000, feeSen: 2300, netSen: 227700 });
    expect(r.statedNetSen).toBe(227700);
    expect(r.adjustmentSen).toBe(0);
  });

  it('takes the TOTAL row BELOW the summary headings, not the first one it meets', () => {
    const r = parseStatement(mbbCfg(), MAYBANK);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.feeSen).toBe(2300);
  });

  it('a "+" in front of a figure is a sign, not a character that breaks it', () => {
    expect(toSen('+2300.00')).toBe(230000);
    expect(toSen('+0.00')).toBe(0);
  });

  it('without the summary configured, the same file still refuses rather than booking a zero fee', () => {
    const r = parseStatement(mbbCfg({ summary_totals: null }), MAYBANK);
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/fee/i);
  });
});

describe('toIsoDate — the year rule', () => {
  it('takes the year from the statement month, and rolls back for a December line on a January statement', () => {
    expect(toIsoDate('05-Jun', { year: 2026, month: 6 })).toBe('2026-06-05');
    expect(toIsoDate('28-Dec', { year: 2027, month: 1 })).toBe('2026-12-28');
    expect(toIsoDate('05-Jun')).toBeNull();
    expect(toIsoDate('05-Jun-2025')).toBe('2025-06-05');
    expect(toIsoDate('05-06-25')).toBe('2025-06-05');
    expect(toIsoDate('17062026')).toBe('2026-06-17');
    expect(toIsoDate('20260617')).toBe('2026-06-17');
    expect(toIsoDate('99999999')).toBeNull();
  });
});

describe('parseStatement — a refund line', () => {
  it('a negative gross keeps its sign and its fee stays a deduction', () => {
    const r = parseStatement(baseCfg(), CSV('Txn Date,Approval Code,Gross,MDR', '03/08/2026,R1,(500.00),7.50'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows[0]).toMatchObject({ grossSen: -50000, feeSen: 750, netSen: -49250 });
  });
});

/* Hong Leong's DuitNow QR merchant (owner 2026-11-09: 这个hlbb merchant 的0000PP
   是qr direct 去bank 的，不算卡机的). The file is the card layout, but every line
   says DN (DuitNow QR) in TENURE/CASHOUT* and carries 0000PP where a card's
   approval code sits — a placeholder, the same on every QR line, never a
   reference. Read off the owner's 00005992284_20261101.CSV, line for line. */
describe('parseStatement — Hong Leong DuitNow QR lines', () => {
  const QR_HEADING = 'DATE,BATCH,INVOICE/AUTHO,CARD NUMBER,TENURE/CASHOUT*,TRXN AMOUNT,MDR,LATE FEE,MDR FLAT(RM),INTERCHANGE FEE,TRXN NET';
  const HLB_QR = [
    'MERCHANT NO:,00005992284,,,TRADING NAME:,2990                                              ',
    'SUMMARY',
    'TRANSACTION TYPE,,,,,TRXN AMOUNT,MDR/INCENTIVE,LATE FEE,,AMOUNT PAYABLE',
    'SALES & MANUAL POSTINGS,,,,,3340.00,0.00,0.00,,3340.00',
    'BALANCE FROM PREVIOUS DAY,,,,,0.00,,,,0.00',
    ',,,,,3340.00,0.00,0.00,,3340.00',
    ',,,,,,,,TOTAL AMOUNT PAYABLE,3340.00',
    'SALES & MANUAL POSTINGS / CASH OUT',
    'TRANSACTION TYPE,,,,ITEMS,TRXN AMOUNT,MDR,LATE FEE,,TRXN NET',
    'SALES,HLB CARD,Wallet,,1,3240.00,0.000000,0.000000,,3240.000000',
    'SALES,NON-HLB CARDS,Wallet,,1,100.00,0.000000,0.000000,,100.000000',
    ',,,Total,2,3340.00,0.000000,0.000000,,3340.000000',
    ',,,,,,,Total Sales/Manual Posting,,3340.00',
    ',,,,,,,Total MDR Charged,,0.00',
    ',,,,,,,,,',
    'TERMINAL ID:,00033052346',
    QR_HEADING,
    '01-Nov,29023,0000PP,2611-01xx-xxxx-2017-26,DN,100.00,0.000000,0.000000,0.00,0,100.000000',
    ',,,Batch Total,1,100.00,0.000000,0.000000,,,100.000000',
    ',,,Sub-Total,1,100.00,0.000000,0.000000,,,100.000000',
    'TERMINAL ID:,00033052347',
    QR_HEADING,
    '31-Oct,29023,0000PP,2610-31xx-xxxx-2026-41,DN,3240.00,0.000000,0.000000,0.00,0,3240.000000',
    ',,,Batch Total,1,3240.00,0.000000,0.000000,,,3240.000000',
    ',,,Sub-Total,1,3240.00,0.000000,0.000000,,,3240.000000',
    '',
    '*Cash Out Description Code:  CP - Cash Out Purchase Amount  CO - Cash Out Withdrawal Amount',
    '                                                            WC - WeChat China QR                    DN - DuitNow QR',
    '                                                            WL - WeChat Local QR',
  ].join('\r\n');

  const HLB_MAP = { date: 'DATE', ref: 'INVOICE/AUTHO', gross: 'TRXN AMOUNT', fee: 'MDR', net: 'TRXN NET', qr: 'TENURE/CASHOUT*', qr_values: 'DN,WC,WL' };
  const hlbCfg = (over: Partial<ParseConfig> = {}): ParseConfig => ({
    code: 'HLB', statement_format: 'CSV', fee_method: 'stated', column_map: HLB_MAP, statementMonth: '2026-11', ...over,
  });

  it('marks every DN line as QR money, with no reference', () => {
    const r = parseStatement(hlbCfg(), HLB_QR);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toEqual([
      { lineNo: 18, txnDate: '2026-11-01', ref: null, grossSen: 10000, feeSen: 0, netSen: 10000, channel: 'QR', terminalId: '00033052346' },
      { lineNo: 23, txnDate: '2026-10-31', ref: null, grossSen: 324000, feeSen: 0, netSen: 324000, channel: 'QR', terminalId: '00033052347' },
    ]);
  });

  it('a card line in the same layout keeps its approval code and is not QR', () => {
    const r = parseStatement(hlbCfg({ statementMonth: '2026-08' }), CSV(
      QR_HEADING,
      '16-Aug,64265,663554,4902-82xx-xxxx-2474,  ,1800.00,16.200000,0.000000,0.90,="0.6%",1783.800000',
      '22-Aug,28614,0000PP,2608-22xx-xxxx-2015-97,DN,250.00,0.000000,0.000000,0.00,0,250.000000',
    ));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows.map((x) => [x.ref, x.channel ?? null])).toEqual([['663554', null], [null, 'QR']]);
  });

  it('a WeChat QR code counts too, written any case', () => {
    const r = parseStatement(hlbCfg({ statementMonth: '2026-08' }), CSV(
      QR_HEADING,
      '22-Aug,28614,0000PP,x,wc,250.00,0.000000,0.000000,0.00,0,250.000000',
    ));
    expect(r.ok && r.rows[0]!.channel).toBe('QR');
  });

  it('a merchant whose layout names no QR column reads exactly as before', () => {
    const { qr: _qr, qr_values: _values, ...cardOnly } = HLB_MAP;
    const r = parseStatement(hlbCfg({ column_map: cardOnly }), HLB_QR);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows.map((x) => [x.ref, x.channel ?? null])).toEqual([['0000PP', null], ['0000PP', null]]);
  });

  it('the QR heading is not required: a file without that column still reads', () => {
    const r = parseStatement(hlbCfg({ statementMonth: '2026-08' }), CSV(
      'DATE,INVOICE/AUTHO,TRXN AMOUNT,MDR,TRXN NET',
      '16-Aug,663554,1800.00,16.200000,1783.800000',
    ));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows[0]).toMatchObject({ ref: '663554', grossSen: 180000 });
    expect(r.rows[0]!.channel ?? null).toBeNull();
  });
});

/* Owner 2026-12-30: GHL lists its own MONTHLY FEE among the card sales. The tax sits on
   top, so its net is larger than its gross, and the whole report was refused over it,
   sales included. The layout names such a line; it is left out and said. */
describe("parseStatement — the merchant's own charge among the sales", () => {
  const HEADING = 'tx_create_date,gateway_tx_id,mah_ref,product_itemname,tx_code_true,terminal_id,currency_code,currency_tx_amount,tx_amount,merchant_mdr_amount,product_commission_amount,vat_amount,net_amount,tokenized_fee_amount';
  const SALE_1 = "2026-08-27 11:20:00.0,'600000000001,'X1,VISA-Scheme Credit/VISA-SC,PAYMENT,60000001,MYR,,1000.0000,-12.0000,0.0000,0.0000,988.0000,0.0000";
  const SALE_2 = "2026-08-27 19:40:00.0,'600000000002,'X2,MASTER-Scheme Credit/MASTER-SC,PAYMENT,60000001,MYR,,2000.0000,-24.0000,0.0000,0.0000,1976.0000,0.0000";
  const FEE = "2026-08-28 00:00:00.0,'M000001P000D00000000,,MASTER-Scheme Debit,MONTHLY FEE,,MYR,,-30.0000,0.0000,0.0000,-2.4000,-32.4000,0.0000";
  const LAYOUT = { date: 'tx_create_date', ref: 'gateway_tx_id', gross: 'tx_amount', fee: 'merchant_mdr_amount', net: 'net_amount' };
  const NAMED = { ...LAYOUT, charge: 'tx_code_true', charge_values: 'MONTHLY FEE' };
  const ghl = (column_map: ParseConfig['column_map'] = NAMED): ParseConfig => ({
    code: 'GHL', statement_format: 'CSV', fee_method: 'gross-minus-net', column_map,
  });

  it('reads the sales, leaves the fee out and says what it was', () => {
    const r = parseStatement(ghl(), CSV(HEADING, SALE_1, SALE_2, FEE));
    expect(r).toMatchObject({
      ok: true, grossSen: 300000, feeSen: 3600, netSen: 296400, skippedLines: 0, adjustmentSen: 0,
      periodFrom: '2026-08-27', periodTo: '2026-08-27',
      chargeLines: [{ lineNo: 4, name: 'MONTHLY FEE', chargeSen: 3240 }],
    });
    expect(r.ok && r.rows.map((x) => [x.lineNo, x.ref, x.netSen])).toEqual([[2, '600000000001', 98800], [3, '600000000002', 197600]]);
  });

  it('a file with no such line says there was none', () => {
    const r = parseStatement(ghl(), CSV(HEADING, SALE_1));
    expect(r).toMatchObject({ ok: true, chargeLines: [], netSen: 98800 });
  });

  it('a file of nothing but the fee is refused, saying where the fee is booked', () => {
    const r = parseStatement(ghl(), CSV(HEADING, FEE));
    expect(r).toEqual({
      ok: false,
      reason: "Nothing to upload: this file has no sale, only GHL's own charge (MONTHLY FEE RM 32.40). GHL takes it off a payout — book it on Bank Recon when that payout comes in short.",
    });
  });

  it('several names, in any case, each on its own line', () => {
    const r = parseStatement(ghl({ ...NAMED, charge_values: 'monthly fee, TERMINAL RENTAL' }), CSV(
      HEADING, SALE_1, FEE, FEE.replace('MONTHLY FEE', 'Terminal Rental').replace('-32.4000', '-10.8000'),
    ));
    expect(r.ok && r.chargeLines).toEqual([
      { lineNo: 3, name: 'MONTHLY FEE', chargeSen: 3240 },
      { lineNo: 4, name: 'Terminal Rental', chargeSen: 1080 },
    ]);
  });

  it('a charge whose amount cannot be read refuses the file, naming the line', () => {
    const r = parseStatement(ghl(), CSV(HEADING, SALE_1, FEE.replace('-32.4000', 'n/a')));
    expect(r).toEqual({ ok: false, reason: 'Line 3: cannot read the amount "n/a" of the MONTHLY FEE.' });
  });

  it('only a named line is left out: a refund stays a line of the report', () => {
    const refund = SALE_2.replace('PAYMENT', 'REFUND').replace('2000.0000', '-2000.0000').replace('-24.0000', '24.0000').replace('1976.0000', '-1976.0000');
    const r = parseStatement(ghl(), CSV(HEADING, SALE_1, refund, FEE));
    expect(r.ok && r.rows.map((x) => x.netSen)).toEqual([98800, -197600]);
    expect(r.ok && r.chargeLines.map((l) => l.lineNo)).toEqual([4]);
  });

  it('any other line whose net is larger than its gross still refuses the file', () => {
    const wrongNet = SALE_2.replace('1976.0000', '2024.0000');
    for (const [layout, line] of [[NAMED, wrongNet], [LAYOUT, FEE]] as const) {
      const r = parseStatement(ghl(layout), CSV(HEADING, SALE_1, line));
      expect(!r.ok && r.reason).toMatch(/^Line 3: the net .* is larger than the gross/);
    }
  });
});

describe('cardTotalsOf', () => {
  const ok = (rows: Array<Partial<ParsedRow> & { grossSen: number; netSen: number }>, statedNetSen: number | null = null) => ({
    ok: true as const, chargeLines: [],
    rows: rows.map((x, i) => ({ lineNo: i + 1, txnDate: '2026-11-01', ref: null, feeSen: 0, ...x })),
    grossSen: rows.reduce((s, x) => s + x.grossSen, 0),
    feeSen: rows.reduce((s, x) => s + (x.feeSen ?? 0), 0),
    netSen: rows.reduce((s, x) => s + x.netSen, 0),
    periodFrom: '2026-11-01', periodTo: '2026-11-01', skippedLines: 0, statedNetSen, adjustmentSen: 0,
  });

  it('leaves QR lines out of every total', () => {
    expect(cardTotalsOf(ok([
      { grossSen: 162000, feeSen: 1620, netSen: 160380 },
      { grossSen: 324000, netSen: 324000, channel: 'QR' },
    ]))).toEqual({ grossSen: 162000, feeSen: 1620, netSen: 160380, statedNetSen: null });
  });

  it('a report of nothing but QR lines owes nothing through the clearing account', () => {
    expect(cardTotalsOf(ok([{ grossSen: 10000, netSen: 10000, channel: 'QR' }], 10000)))
      .toEqual({ grossSen: 0, feeSen: 0, netSen: 0, statedNetSen: 0 });
  });
});

/* Owner 2026-11-27 (我上传的merchant report 应该是有terminal id 的 → 往后上传后都要保存起来):
   every bank names the card terminal of each line, either in a column of its own
   or on a TERMINAL ID line heading the lines it swiped. */
describe('parseStatement — the card terminal each line names', () => {
  const terminalsOf = (r: ReturnType<typeof parseStatement>): Array<string | null> =>
    (r.ok ? r.rows.map((x) => x.terminalId ?? null) : []);

  it('reads a terminal column by any name a bank gives it, line by line', () => {
    for (const heading of ['TID', 'Terminal No.', 'terminal_id', 'Terminal ID']) {
      const r = parseStatement(baseCfg(), CSV(
        `Txn Date,Approval Code,Gross,MDR,${heading}`,
        "2026-08-01,111111,100.00,1.00,10000001",
        "2026-08-01,222222,200.00,2.00,'10000002",
      ));
      expect(terminalsOf(r), heading).toEqual(['10000001', '10000002']);
    }
  });

  it('reads Maybank\'s Terminal No. across its doubled commas', () => {
    const r = parseStatement(baseCfg({ column_map: { date: 'Tran Date', ref: 'Auth Code', gross: 'Amount', fee: 'Fee' } }), CSV(
      'Card Number,,Amount,,Tran Date,,Auth Code,,Terminal No.,,Fee,',
      '400000******0001,,1500.00,,01/08/26,,333333,,10000003,,7.50,',
    ));
    expect(terminalsOf(r)).toEqual(['10000003']);
  });

  it('a TERMINAL ID line heads the lines under it, until the next one', () => {
    const r = parseStatement(baseCfg(), CSV(
      'TERMINAL ID :,10000004,,,',
      'Txn Date,Approval Code,Gross,MDR',
      '2026-08-01,111111,100.00,1.00',
      '2026-08-01,222222,200.00,2.00',
      'TERMINAL ID:,10000005',
      'Txn Date,Approval Code,Gross,MDR',
      '2026-08-02,333333,300.00,3.00',
    ));
    expect(terminalsOf(r)).toEqual(['10000004', '10000004', '10000005']);
  });

  it("a line's own terminal column wins over the TERMINAL ID line above it", () => {
    const r = parseStatement(baseCfg(), CSV(
      'TERMINAL ID:,10000006',
      'Txn Date,Approval Code,Gross,MDR,TID',
      '2026-08-01,111111,100.00,1.00,10000007',
      '2026-08-01,222222,200.00,2.00,',
    ));
    expect(terminalsOf(r)).toEqual(['10000007', '10000006']);
  });

  it('a report that names no terminal leaves its lines without one', () => {
    const r = parseStatement(baseCfg(), CSV(
      'Txn Date,Approval Code,Gross,MDR',
      '2026-08-01,111111,100.00,1.00',
    ));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows[0]).not.toHaveProperty('terminalId');
  });
});
