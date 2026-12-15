// What this file pins — the four rules 系统3 got wrong:
//   1. ONLY a unique reference may auto-match. No unique ref (or an acquirer
//      whose 决定4 config is still blank) ⇒ every line waits for a human.
//   2. The date tolerance comes from the config row, not from a literal in the
//      code (系统3's document said 3 days, its code said 7).
//   3. One settlement can cover several orders — the pairs that add up are
//      pointed at, not left for the operator to find.
//   4. Money already cleared by another line is never offered again.

import { describe, it, expect } from 'vitest';
import { matchStatement as decide, recordedNotArrived, listOnce, UNTAGGED_LIST, type PaymentCandidate, type MatchConfig } from './settlement-match';
import type { ParsedRow } from './settlement-parse';

/** The matcher with nothing settled, no Online money and nothing keyed under
    another bank, unless the case says so. The callers must name every pool. */
const matchStatement = (
  config: MatchConfig, rows: ParsedRow[], payments: PaymentCandidate[],
  settled: ReadonlySet<string> = new Set(), online: PaymentCandidate[] = [], otherBank: PaymentCandidate[] = [],
) => decide(config, rows, payments, settled, online, otherBank);

const row = (over: Partial<ParsedRow> = {}): ParsedRow => ({
  lineNo: 2, txnDate: '2026-08-03', ref: 'A1', grossSen: 100000, feeSen: 1500, netSen: 98500, ...over,
});

const pay = (over: Partial<PaymentCandidate> = {}): PaymentCandidate => ({
  source: 'SOPAY', id: 'p1', docNo: 'SO-2608-001', paidOn: '2026-08-01',
  amountSen: 100000, approvalCode: 'A1', customerName: null, ...over,
});

const cfg = (over: Partial<MatchConfig> = {}): MatchConfig => ({
  code: 'MBB', has_unique_ref: true, date_tolerance_days: 3, ...over,
});

describe('the unique reference is the only automatic path', () => {
  it('one payment carrying the reference auto-matches, and says why', () => {
    const [d] = matchStatement(cfg(), [row()], [pay()]);
    expect(d.bucket).toBe('MATCHED');
    expect(d.matchReason).toBe('ref');
    expect(d.matched.map((p) => p.id)).toEqual(['p1']);
    expect(d.clue).toMatch(/SO-2608-001/);
  });

  it('leading zeros and case do not hide a reference from itself', () => {
    const [d] = matchStatement(cfg(), [row({ ref: '00123' })], [pay({ approvalCode: '123' })]);
    expect(d.bucket).toBe('MATCHED');
  });

  it('an acquirer WITHOUT a unique reference never auto-confirms — the GHL rule', () => {
    const [d] = matchStatement(cfg({ code: 'GHL', has_unique_ref: false }), [row()], [pay()]);
    expect(d.bucket).toBe('NEEDS_CONFIRM');
    expect(d.matched).toHaveLength(0);
    expect(d.candidates.map((p) => p.id)).toEqual(['p1']);
    expect(d.clue).toMatch(/no unique reference/i);
  });

  it('an acquirer whose config is still blank counts as "no unique reference"', () => {
    const [d] = matchStatement(cfg({ has_unique_ref: null }), [row()], [pay()]);
    expect(d.bucket).toBe('NEEDS_CONFIRM');
  });

  it('two payments on the same amount and date are offered but never pre-ticked', () => {
    const [d] = matchStatement(cfg(), [row({ ref: 'ZZZ' })], [
      pay({ approvalCode: 'A9' }),
      pay({ id: 'p2', docNo: 'SO-2608-002', approvalCode: 'B8' }),
    ]);
    expect(d.candidates).toHaveLength(2);
    expect(d.suggested).toHaveLength(0);
    expect(d.clue).toMatch(/pick the right one/);
  });

  it('two payments sharing a reference is a question, not a guess', () => {
    const [d] = matchStatement(cfg(), [row()], [pay(), pay({ id: 'p2', docNo: 'SO-2608-002' })]);
    expect(d.bucket).toBe('NEEDS_CONFIRM');
    expect(d.candidates).toHaveLength(2);
  });

  /* The owner cannot guarantee the approval code was typed correctly (2026-08-18:
     我没办法确定 authorised code salesperson 一定填对), so a reference that hits
     nothing must not become 'no payment recorded' — it falls through to amount
     and date, and when there is exactly ONE the system offers it, pre-ticked,
     for a human to confirm. Offered, never taken. */
  it('a reference that matches nothing falls through to amount+date, and the single answer is offered', () => {
    const [d] = matchStatement(cfg(), [row({ ref: 'ZZZ' })], [pay({ approvalCode: 'A9' })]);
    expect(d.bucket).toBe('NEEDS_CONFIRM');
    expect(d.matchReason).toBe('amount+date');
    expect(d.suggested.map((p) => p.docNo)).toEqual(['SO-2608-001']);
    expect(d.matched).toHaveLength(0);
    expect(d.clue).toMatch(/Reference ZZZ matched nothing/);
    expect(d.clue).toMatch(/Check it and confirm/);
  });
});

/* Owner 2026-10-21: 同一个 approval code 但金额不一样时，不自动配，改成让你自己
   选. PBB's 16/09 RM 4,000 line was auto-matched to the RM 3,500 payment that
   carried its code — the only one the screen could see — and the confirm,
   which needs the line made to the sen, refused it at every "Confirm all". */
describe('one payment carrying the reference, but for a different amount', () => {
  it('is never taken by itself: offered first, with the payments that could make the line, nothing ticked', () => {
    const [d] = matchStatement(cfg(), [row({ ref: '213017', grossSen: 400000 })], [
      pay({ id: 'p97', docNo: 'HC-SO-2609-097', approvalCode: '213017', amountSen: 350000 }),
      pay({ id: 'x1', docNo: 'SO-X1', approvalCode: null, amountSen: 50000 }),
      pay({ id: 'x2', docNo: 'SO-X2', approvalCode: null, amountSen: 400000 }),
      pay({ id: 'far', docNo: 'SO-FAR', approvalCode: null, amountSen: 400000, paidOn: '2026-07-01' }),
    ]);
    expect(d.bucket).toBe('NEEDS_CONFIRM');
    expect(d.matchReason).toBe('ref');
    expect(d.matched).toEqual([]);
    expect(d.suggested).toEqual([]);
    expect(d.candidates.map((p) => p.id)).toEqual(['p97', 'x2', 'x1']);
    expect(d.comboHints).toEqual([['p97', 'x1']]);
    expect(d.clue).toBe('Reference 213017 is on HC-SO-2609-097, but for RM 3,500.00 — this line is RM 4,000.00. Pick the payment(s) that make it.');
  });

  it('claims nothing, so the same payment is still there for the line it does belong to', () => {
    const ds = matchStatement(cfg(), [
      row({ lineNo: 1, ref: '213017', grossSen: 400000 }),
      row({ lineNo: 2, ref: '555', grossSen: 350000 }),
    ], [pay({ id: 'p97', approvalCode: '213017', amountSen: 350000 })]);
    expect(ds[0]!.bucket).toBe('NEEDS_CONFIRM');
    expect(ds[1]!.candidates.map((p) => p.id)).toEqual(['p97']);
  });
});

/* Owner 2026-12-15, on an AEON report whose lines read "no sale in the ERP": 我发现有些
   approval code 是对的上的. Each sale was there with the line's own code, amount and day,
   keyed under another bank. Those three agreeing puts it forward; a person confirms. */
describe('a sale keyed under another bank', () => {
  const aeon = cfg({ code: 'AEON', date_tolerance_days: 7 });
  const keyed = (bank: string, over: Partial<PaymentCandidate> = {}) => pay({ merchantProvider: bank, keyedUnder: bank, ...over });
  const ids = (list: PaymentCandidate[]) => list.map((p) => p.id);
  const ask = (line: Partial<ParsedRow>, own: PaymentCandidate[], other: PaymentCandidate[], settled: ReadonlySet<string> = new Set(), config = aeon) =>
    matchStatement(config, [row(line)], own, settled, [], other)[0]!;

  it('is put forward, ticked and named with that bank, when the code, the amount and the day agree — never taken', () => {
    const d = ask({ ref: '090666' }, [], [keyed('PBB', { approvalCode: '90666' })]);
    expect(d).toMatchObject({ bucket: 'NEEDS_CONFIRM', matchReason: 'ref', matched: [], comboHints: [] });
    expect(ids(d.suggested)).toEqual(['p1']);
    expect(ids(d.candidates)).toEqual(['p1']);
    expect(d.clue).toBe('Reference 090666 matches SO-2608-001 for the same amount, but it was keyed as PBB, not AEON. Check it and confirm — confirming changes the bank to AEON.');
  });

  it('needs all three: another amount, a day outside the window or a code of its own leaves the line with no sale', () => {
    expect(ask({}, [], [keyed('PBB', { amountSen: 99900 })]).bucket).toBe('UNMATCHED');
    expect(ask({}, [], [keyed('PBB', { paidOn: '2026-07-26' })]).bucket).toBe('UNMATCHED');
    expect(ask({}, [], [keyed('PBB', { approvalCode: 'B7' })]).bucket).toBe('UNMATCHED');
    expect(ask({ ref: null }, [], [keyed('PBB')]).bucket).toBe('UNMATCHED');
  });

  it('is not offered once another line or the bank has it', () => {
    expect(ask({}, [], [keyed('PBB')], new Set(['SOPAY:p1'])).bucket).toBe('UNMATCHED');
  });

  it('is never offered to a merchant without a unique reference — its reference is not an approval code', () => {
    expect(ask({}, [], [keyed('PBB')], new Set(), cfg({ code: 'GHL', has_unique_ref: false })).bucket).toBe('UNMATCHED');
  });

  it("changes nothing when the merchant's own payment carries the code and the amount", () => {
    const d = ask({}, [pay({ id: 'own' })], [keyed('PBB')]);
    expect(d.bucket).toBe('MATCHED');
    expect(ids(d.matched)).toEqual(['own']);
  });

  it('comes before a guess on amount and date, which stays on the list unticked', () => {
    const d = ask({}, [pay({ id: 'same', docNo: 'SO-SAME', approvalCode: 'C3' }), pay({ id: 'small', approvalCode: null, amountSen: 500 })], [keyed('PBB')]);
    expect(ids(d.suggested)).toEqual(['p1']);
    expect(ids(d.candidates)).toEqual(['p1', 'same']);
  });

  it("is put forward when the merchant's own payment with the code is for another amount", () => {
    const d = ask({ ref: '213017', grossSen: 400000 },
      [pay({ id: 'own', approvalCode: '213017', amountSen: 350000 })], [keyed('PBB', { approvalCode: '213017', amountSen: 400000 })]);
    expect(ids(d.suggested)).toEqual(['p1']);
    expect(ids(d.candidates)).toEqual(['p1', 'own']);
    expect(d.clue).toContain('but it was keyed as PBB, not AEON');
  });

  it('one swipe, two orders, one of them keyed wrong: both are ticked and only the wrong one is named', () => {
    const d = ask({ grossSen: 500000 },
      [pay({ id: 'own', docNo: 'SO-OWN', amountSen: 300000 })], [keyed('GHL', { docNo: 'SO-WRONG', amountSen: 200000 })]);
    expect(d).toMatchObject({ bucket: 'NEEDS_CONFIRM', matched: [] });
    expect(ids(d.suggested)).toEqual(['own', 'p1']);
    expect(d.clue).toBe('Reference A1 matches SO-OWN + SO-WRONG, which add up to it exactly, but SO-WRONG was keyed as GHL, not AEON. Check them and confirm — confirming changes the bank to AEON.');
  });

  it('two sales each for the whole amount are both listed and neither is ticked', () => {
    const d = ask({}, [], [keyed('PBB', { docNo: 'SO-1' }), keyed('GHL', { id: 'p2', docNo: 'SO-2' })]);
    expect(d.bucket).toBe('NEEDS_CONFIRM');
    expect(d.suggested).toEqual([]);
    expect(ids(d.candidates)).toEqual(['p1', 'p2']);
    expect(d.clue).toContain('SO-1 was keyed as PBB and SO-2 was keyed as GHL, not AEON. Pick the right one');
  });
});

describe('the date tolerance is the configured number', () => {
  it('3 days accepts day 3 and refuses day 4', () => {
    const inside = matchStatement(cfg({ has_unique_ref: false }), [row({ txnDate: '2026-08-04' })], [pay({ paidOn: '2026-08-01' })]);
    expect(inside[0].bucket).toBe('NEEDS_CONFIRM');

    const outside = matchStatement(cfg({ has_unique_ref: false }), [row({ txnDate: '2026-08-05' })], [pay({ paidOn: '2026-08-01' })]);
    expect(outside[0].bucket).toBe('UNMATCHED');
  });

  it('a wider tolerance in the config widens the window, with no code change', () => {
    const [d] = matchStatement(cfg({ has_unique_ref: false, date_tolerance_days: 7 }), [row({ txnDate: '2026-08-07' })], [pay({ paidOn: '2026-08-01' })]);
    expect(d.bucket).toBe('NEEDS_CONFIRM');
  });
});

describe('one swipe, several orders', () => {
  it('points at the pair that adds up exactly', () => {
    const [d] = matchStatement(
      cfg({ has_unique_ref: false }),
      [row({ grossSen: 150000, ref: null })],
      [pay({ id: 'a', amountSen: 100000 }), pay({ id: 'b', amountSen: 50000 }), pay({ id: 'c', amountSen: 30000 })],
    );
    expect(d.bucket).toBe('NEEDS_CONFIRM');
    expect(d.comboHints).toContainEqual(['a', 'b']);
    expect(d.clue).toMatch(/add up/);
  });
});

describe('money is only ever settled once', () => {
  it('a payment cleared by an earlier statement is not offered again', () => {
    const settled = new Set(['SOPAY:p1']);
    const [d] = matchStatement(cfg(), [row()], [pay()], settled);
    expect(d.bucket).toBe('UNMATCHED');
    expect(d.candidates).toHaveLength(0);
  });

  it('two lines of the SAME file cannot both take the same payment', () => {
    const [first, second] = matchStatement(cfg(), [row({ lineNo: 2 }), row({ lineNo: 3 })], [pay()]);
    expect(first.bucket).toBe('MATCHED');
    expect(second.bucket).toBe('UNMATCHED');
  });
});

describe('watchlist 1 — recorded, not arrived', () => {
  it('lists unsettled payments oldest first, with their age', () => {
    const list = recordedNotArrived(
      [pay({ id: 'old', paidOn: '2026-07-20' }), pay({ id: 'new', paidOn: '2026-08-14' }), pay({ id: 'done' })],
      new Set(['SOPAY:done']),
      '2026-08-16',
    );
    expect(list.map((p) => p.id)).toEqual(['old', 'new']);
    expect(list[0].ageDays).toBe(27);
  });

  /* docs/bugs/0688 — the same untagged instalment, in every acquirer's pool,
     was four rows and four times the money on the watch screens. */
  it('an untagged payment is listed once, under no acquirer; a tagged one keeps its acquirer', () => {
    const listed = new Set<string>();
    const untagged = pay({ id: 'u1', merchantProvider: null });
    const mbb = listOnce([pay({ merchantProvider: 'MBB' }), untagged], 'MBB', listed);
    const ghl = listOnce([untagged], 'GHL', listed);
    expect(mbb.map((p) => [p.id, p.acquirerCode])).toEqual([['p1', 'MBB'], ['u1', null]]);
    expect(ghl).toEqual([]);
    expect(UNTAGGED_LIST).toBe('Untagged');
  });
});

/* 顾客可能刷一次卡，但是还两个单 (owner, 2026-08-20). Two was always suggested;
   three worked only if the operator found it himself, because the hint looked
   for pairs and nothing else. Both are the same act. */
describe('one swipe settling several orders', () => {
  const pay = (id: string, sen: number): PaymentCandidate =>
    ({ source: 'SOPAY', id, docNo: `SO-${id}`, paidOn: '2026-08-01', amountSen: sen, approvalCode: null, customerName: null });

  const line = (grossSen: number) => matchStatement(
    { code: 'GHL', has_unique_ref: false, date_tolerance_days: 3 },
    [{ lineNo: 1, txnDate: '2026-08-01', ref: null, grossSen, feeSen: 0, netSen: grossSen }],
    [pay('a', 60000), pay('b', 40000), pay('c', 25000), pay('d', 15000)],
    new Set<string>(),
  )[0]!;

  it('points at the pair that adds up', () => {
    expect(line(100000).comboHints).toContainEqual(['a', 'b']);
  });

  it('points at the THREE that add up, which used to be invisible', () => {
    const d = line(125000);
    expect(d.comboHints).toContainEqual(['a', 'b', 'c']);
  });

  it('takes four when four is the answer', () => {
    expect(line(140000).comboHints).toContainEqual(['a', 'b', 'c', 'd']);
  });

  it('offers nothing at all when nothing adds up', () => {
    expect(line(123456).comboHints).toEqual([]);
  });

  it('stops at five suggestions', () => {
    const many = Array.from({ length: 10 }, (_, i) => pay(`p${i}`, 10000));
    const d = matchStatement(
      { code: 'GHL', has_unique_ref: false, date_tolerance_days: 3 },
      [{ lineNo: 1, txnDate: '2026-08-01', ref: null, grossSen: 20000, feeSen: 0, netSen: 20000 }],
      many, new Set<string>(),
    )[0]!;
    expect(d.comboHints.length).toBeLessThanOrEqual(5);
    expect(d.comboHints.length).toBeGreaterThan(0);
  });
});

describe('pre-ticking the set that adds up', () => {
  const pay = (id: string, sen: number): PaymentCandidate =>
    ({ source: 'SOPAY', id, docNo: `SO-${id}`, paidOn: '2026-08-01', amountSen: sen, approvalCode: null, customerName: null });

  const decide = (grossSen: number, pool: PaymentCandidate[]) => matchStatement(
    { code: 'GHL', has_unique_ref: false, date_tolerance_days: 3 },
    [{ lineNo: 1, txnDate: '2026-08-01', ref: null, grossSen, feeSen: 0, netSen: grossSen }],
    pool, new Set<string>(),
  )[0]!;

  it('ticks two when two is the only way', () => {
    const d = decide(100000, [pay('a', 60000), pay('b', 40000), pay('c', 33000)]);
    expect(d.suggested?.map((p) => p.id)).toEqual(['a', 'b']);
    expect(d.clue).toMatch(/SO-a \+ SO-b add up to it exactly/);
  });

  it('ticks THREE when three is the only way', () => {
    const d = decide(125000, [pay('a', 60000), pay('b', 40000), pay('c', 25000)]);
    expect(d.suggested?.map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(d.clue).toMatch(/add up to it exactly/);
  });

  it('ticks nothing when the amount can be made two ways', () => {
    const d = decide(100000, [pay('a', 60000), pay('b', 40000), pay('c', 60000), pay('d', 40000)]);
    expect(d.suggested).toEqual([]);
    expect(d.clue).toMatch(/set\(s\) of payments add up to this amount — pick the right one/);
  });
});

/* 多张 so 那边放的 approval code 都一样，然后加起来金额是对的上卡机报告的，你不能
   自动核对吗 (owner, 2026-08-20). He is right: one reference shared by several
   payments that add up to the line exactly is one swipe the till split across
   documents — the strongest evidence this module ever gets, and it used to be
   sent to a human as "pick the right one", asking him to choose between things
   that are not alternatives. */
describe('one swipe, one reference, several documents', () => {
  const pay = (id: string, sen: number, code: string | null): PaymentCandidate =>
    ({ source: 'SOPAY', id, docNo: `SO-${id}`, paidOn: '2026-08-01', amountSen: sen, approvalCode: code, customerName: null });

  const decide = (grossSen: number, pool: PaymentCandidate[], ref = 'A123') => matchStatement(
    { code: 'MBB', has_unique_ref: true, date_tolerance_days: 3 },
    [{ lineNo: 1, txnDate: '2026-08-01', ref, grossSen, feeSen: 0, netSen: grossSen }],
    pool, new Set<string>(),
  )[0]!;

  it('auto-matches when they carry the same code and add up exactly', () => {
    const d = decide(125000, [pay('a', 80000, 'A123'), pay('b', 45000, 'A123')]);
    expect(d.bucket).toBe('MATCHED');
    expect(d.matchReason).toBe('ref');
    expect(d.matched.map((p) => p.id)).toEqual(['a', 'b']);
    expect(d.clue).toMatch(/matches 2 payments that add up to it exactly/);
    expect(d.clue).toMatch(/SO-a \+ SO-b/);
  });

  it('takes three the same way', () => {
    const d = decide(150000, [pay('a', 80000, 'A123'), pay('b', 45000, 'A123'), pay('c', 25000, 'A123')]);
    expect(d.bucket).toBe('MATCHED');
    expect(d.matched).toHaveLength(3);
  });

  /* The owner, when this used to insist that ALL of them add up: 这个情况当他对
     的上卡机报告的数额也不应该出现不是? He is right. The usual cause of an extra
     payment wearing this reference is a code mis-keyed onto an unrelated sale,
     and the documents that add up ARE the swipe. */
  it('takes the ones that add up and leaves the odd one out, saying so', () => {
    const d = decide(125000, [pay('a', 80000, 'A123'), pay('b', 45000, 'A123'), pay('c', 30000, 'A123')]);
    expect(d.bucket).toBe('MATCHED');
    expect(d.matched.map((p) => p.id)).toEqual(['a', 'b']);
    expect(d.clue).toMatch(/1 other payment\(s\) carry this reference and are not part of it — they stay open/);
  });

  it('leaves the odd one unclaimed, so the watchlist can carry it', () => {
    const pool = [pay('a', 80000, 'A123'), pay('b', 45000, 'A123'), pay('c', 30000, 'A123')];
    const d = decide(125000, pool);
    const taken = new Set(d.matched.map((p) => `SOPAY:${p.id}`));
    expect(recordedNotArrived(pool, taken, '2026-08-05').map((p) => p.id)).toEqual(['c']);
  });

  it('takes a single payment when that is what adds up', () => {
    const d = decide(125000, [pay('a', 125000, 'A123'), pay('b', 30000, 'A123')]);
    expect(d.bucket).toBe('MATCHED');
    expect(d.matched.map((p) => p.id)).toEqual(['a']);
  });

  it('asks when the amount can be made two ways', () => {
    const d = decide(125000, [pay('a', 70000, 'A123'), pay('b', 55000, 'A123'), pay('c', 55000, 'A123')]);
    expect(d.bucket).toBe('NEEDS_CONFIRM');
    expect(d.comboHints.length).toBeGreaterThan(1);
  });

  it('asks when no combination of them makes the line, naming both totals', () => {
    const d = decide(125000, [pay('a', 80000, 'A123'), pay('b', 30000, 'A123')]);
    expect(d.bucket).toBe('NEEDS_CONFIRM');
    expect(d.clue).toMatch(/no combination of them makes RM 1,250\.00 \(they come to RM 1,100\.00\)/);
  });

  it('claims every payment it took', () => {
    const ds = matchStatement(
      { code: 'MBB', has_unique_ref: true, date_tolerance_days: 3 },
      [
        { lineNo: 1, txnDate: '2026-08-01', ref: 'A123', grossSen: 125000, feeSen: 0, netSen: 125000 },
        { lineNo: 2, txnDate: '2026-08-01', ref: 'A123', grossSen: 125000, feeSen: 0, netSen: 125000 },
      ],
      [pay('a', 80000, 'A123'), pay('b', 45000, 'A123')],
      new Set<string>(),
    );
    expect(ds[0]!.bucket).toBe('MATCHED');
    expect(ds[1]!.bucket).not.toBe('MATCHED');
  });

  it('never auto-matches for an acquirer with no unique reference', () => {
    const d = matchStatement(
      { code: 'GHL', has_unique_ref: false, date_tolerance_days: 3 },
      [{ lineNo: 1, txnDate: '2026-08-01', ref: 'A123', grossSen: 125000, feeSen: 0, netSen: 125000 }],
      [pay('a', 80000, 'A123'), pay('b', 45000, 'A123')],
      new Set<string>(),
    )[0]!;
    expect(d.bucket).toBe('NEEDS_CONFIRM');
  });
});

/* 他可能不止两张单加起来，可能超过两张 (owner, 2026-08-20). There is no ceiling
   on how many documents one swipe covers, so there must be none in the matcher
   either — a cap would fail silently, telling the operator to "pick the right
   one" and giving him no reason why. */
describe('a swipe covering many documents', () => {
  const pay = (id: string, sen: number, code: string | null = 'A123'): PaymentCandidate =>
    ({ source: 'SOPAY', id, docNo: `SO-${id}`, paidOn: '2026-08-01', amountSen: sen, approvalCode: code, customerName: null });

  const byRef = (grossSen: number, pool: PaymentCandidate[]) => matchStatement(
    { code: 'MBB', has_unique_ref: true, date_tolerance_days: 3 },
    [{ lineNo: 1, txnDate: '2026-08-01', ref: 'A123', grossSen, feeSen: 0, netSen: grossSen }],
    pool, new Set<string>(),
  )[0]!;

  it('auto-matches six documents on one code', () => {
    const six = [pay('a', 10000), pay('b', 20000), pay('c', 30000), pay('d', 40000), pay('e', 50000), pay('f', 60000)];
    const d = byRef(210000, six);
    expect(d.bucket).toBe('MATCHED');
    expect(d.matched).toHaveLength(6);
  });

  it('auto-matches ten', () => {
    const ten = Array.from({ length: 10 }, (_, i) => pay(`p${i}`, 10000 + i * 1000));
    const d = byRef(ten.reduce((s, p) => s + p.amountSen, 0), ten);
    expect(d.bucket).toBe('MATCHED');
    expect(d.matched).toHaveLength(10);
  });

  it('picks five out of six when the sixth is not part of it', () => {
    const d = byRef(150000, [
      pay('a', 10000), pay('b', 20000), pay('c', 30000),
      pay('d', 40000), pay('e', 50000), pay('odd', 7700),
    ]);
    expect(d.bucket).toBe('MATCHED');
    expect(d.matched.map((p) => p.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(d.clue).toMatch(/1 other payment\(s\)/);
  });

  it('hints at five documents when the code matched nothing', () => {
    const d = matchStatement(
      { code: 'GHL', has_unique_ref: false, date_tolerance_days: 3 },
      [{ lineNo: 1, txnDate: '2026-08-01', ref: null, grossSen: 150000, feeSen: 0, netSen: 150000 }],
      [pay('a', 10000, null), pay('b', 20000, null), pay('c', 30000, null), pay('d', 40000, null), pay('e', 50000, null)],
      new Set<string>(),
    )[0]!;
    expect([...(d.suggested ?? [])].map((p) => p.id).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

/* ── A REFERENCE FAR FROM THE DAY ─────────────────────────────────────────────
   Owner, 2026-09-09, on four PBB lines the screen called "No payment recorded
   near …": each one HAD its payment in the ERP, carrying the identical approval
   code and the identical amount, keyed five to eleven days after the swipe
   because the sale was written up late. PBB's tolerance is three days, so the
   payment was never loaded and the reference was never even looked at.

   The loader now fetches a reference whatever its date (acc/settlement). What
   is pinned here is what the MATCHER does with the distance: it offers the
   payment rather than taking it, because a reference matching across two weeks
   is also the shape of a code mis-keyed onto a later sale — and this is the one
   path that books money without a human. */

describe('a reference that matches outside the date window', () => {
  const far = (days: number) => matchStatement(
    cfg({ date_tolerance_days: 3 }),
    [row({ txnDate: '2026-06-01', ref: '058016' })],
    [pay({ id: 'late', docNo: 'SO-2606-006', approvalCode: '058016', paidOn: '2026-06-01' })]
      .map((p) => ({ ...p, paidOn: new Date(Date.parse('2026-06-01T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10) })),
  );

  it('is offered and pre-ticked, never auto-taken', () => {
    const [d] = far(11);
    expect(d.bucket).toBe('NEEDS_CONFIRM');
    expect(d.matched).toEqual([]);
    expect(d.candidates.map((p) => p.id)).toEqual(['late']);
    expect(d.suggested.map((p) => p.id)).toEqual(['late']);
  });

  it('says the document, the day it was recorded and how far off it is', () => {
    const [d] = far(11);
    expect(d.clue).toMatch(/SO-2606-006/);
    expect(d.clue).toMatch(/2026-06-12/);
    expect(d.clue).toMatch(/11 days/);
    expect(d.clue).toMatch(/outside the 3-day window/);
  });

  it('inside the window it is still taken automatically', () => {
    const [d] = far(2);
    expect(d.bucket).toBe('MATCHED');
    expect(d.matched.map((p) => p.id)).toEqual(['late']);
    expect(d.suggested).toEqual([]);
  });

  it('the edge of the window is inside it', () => {
    expect(far(3)[0]!.bucket).toBe('MATCHED');
    expect(far(4)[0]!.bucket).toBe('NEEDS_CONFIRM');
  });

  it('does not claim the payment away from a nearer line', () => {
    const ds = matchStatement(
      cfg({ date_tolerance_days: 3 }),
      [row({ lineNo: 1, txnDate: '2026-06-01', ref: '058016' }),
       row({ lineNo: 2, txnDate: '2026-06-12', ref: '058016' })],
      [pay({ id: 'one', docNo: 'SO-2606-006', approvalCode: '058016', paidOn: '2026-06-12' })],
    );
    expect(ds[0]!.bucket).toBe('NEEDS_CONFIRM');
    expect(ds[0]!.suggested.map((p) => p.id)).toEqual(['one']);
    expect(ds[1]!.bucket).toBe('MATCHED');
    expect(ds[1]!.matched.map((p) => p.id)).toEqual(['one']);
  });
});

/* A DuitNow QR line (owner 2026-11-09: 这个hlbb merchant 的0000PP 是qr direct
   去bank 的，不算卡机的). Its money went straight to the bank, so the sale behind
   it was keyed Online, never Merchant. 2990's 31/10 RM 3,240 QR line was
   "the system's guess" HOW YEE WEN — a card instalment keyed with no bank on
   07/11 — while the QR sale itself, Jenny's, sat keyed Online with the QR's
   own code and the matcher never looked at Online money. */
describe('a QR line is matched to the Online sale, never to card money', () => {
  const qrLine = (over: Partial<ParsedRow> = {}): ParsedRow =>
    row({ lineNo: 23, txnDate: '2026-10-31', ref: null, grossSen: 324000, feeSen: 0, netSen: 324000, channel: 'QR', ...over });
  const howYeeWen = pay({ id: 'how', docNo: '2990-SO-2611-042', paidOn: '2026-11-07', amountSen: 324000, approvalCode: '078120' });
  const jenny = pay({ id: 'jenny', docNo: '2990-SO-2611-041', paidOn: '2026-11-07', amountSen: 324000, approvalCode: '20261031HLBBMYKLA30OQR77370349' });
  const hlb = cfg({ code: 'HLB', has_unique_ref: true, date_tolerance_days: 7 });

  it('takes the one Online payment of the amount as its suggestion, and offers no card payment', () => {
    const [d] = matchStatement(hlb, [qrLine()], [howYeeWen], new Set(), [jenny]);
    expect(d!.bucket).toBe('NEEDS_CONFIRM');
    expect(d!.matchReason).toBe('amount+date');
    expect(d!.matched).toEqual([]);
    expect(d!.candidates.map((p) => p.id)).toEqual(['jenny']);
    expect(d!.suggested.map((p) => p.id)).toEqual(['jenny']);
    expect(d!.clue).toMatch(/QR/);
    expect(d!.clue).toMatch(/2990-SO-2611-041/);
    expect(d!.clue).not.toMatch(/2990-SO-2611-042/);
  });

  it('two Online payments of the amount are offered, neither ticked', () => {
    const [d] = matchStatement(hlb, [qrLine()], [], new Set(), [jenny, pay({ ...jenny, id: 'other', docNo: '2990-SO-2611-099' })]);
    expect(d!.bucket).toBe('NEEDS_CONFIRM');
    expect(d!.candidates.map((p) => p.id)).toEqual(['jenny', 'other']);
    expect(d!.suggested).toEqual([]);
  });

  it('with no Online sale it is "no sale", and says a card payment of the amount may be the QR keyed as card', () => {
    const [d] = matchStatement(hlb, [qrLine()], [howYeeWen], new Set(), []);
    expect(d!.bucket).toBe('UNMATCHED');
    expect(d!.candidates).toEqual([]);
    expect(d!.suggested).toEqual([]);
    expect(d!.clue).toMatch(/2990-SO-2611-042/);
    expect(d!.clue).toMatch(/Online/);
  });

  it('with nothing at all it is simply "no sale"', () => {
    const [d] = matchStatement(hlb, [qrLine({ grossSen: 350000, netSen: 350000 })], [], new Set(), []);
    expect(d!.bucket).toBe('UNMATCHED');
    expect(d!.clue).toMatch(/QR/);
  });

  it('an Online payment outside the window, or already claimed, is not offered', () => {
    const far = pay({ ...jenny, id: 'far', paidOn: '2026-11-09' });
    const [d] = matchStatement(hlb, [qrLine()], [], new Set(['SOPAY:jenny']), [jenny, far]);
    expect(d!.bucket).toBe('UNMATCHED');
  });

  it('one QR payment for two orders of ONE customer: that set is ticked', () => {
    const [d] = matchStatement(hlb, [qrLine({ grossSen: 350000, netSen: 350000 })], [], new Set(), [
      pay({ id: 'a', docNo: 'SO-A', paidOn: '2026-10-31', amountSen: 200000, customerName: 'Tan Ah Kow' }),
      pay({ id: 'b', docNo: 'SO-B', paidOn: '2026-10-31', amountSen: 150000, customerName: ' tan ah kow ' }),
    ]);
    expect(d!.bucket).toBe('NEEDS_CONFIRM');
    expect(d!.suggested.map((p) => p.id).sort()).toEqual(['a', 'b']);
  });

  /* 2990's 31/10 RM 3,500 QR line, on production after #5449: four Online
     payments of four different orders and customers in the window happened to
     add up to it, and were pre-ticked. One QR scan is ONE payer — a set across
     customers is arithmetic, not a payment. */
  it('Online payments of different customers that happen to add up are not offered', () => {
    const [d] = matchStatement(hlb, [qrLine({ grossSen: 350000, netSen: 350000 })], [], new Set(), [
      pay({ id: 'w', docNo: '2990-SO-2608-040', paidOn: '2026-10-29', amountSen: 100000, customerName: 'Wong' }),
      pay({ id: 'x', docNo: '2990-SO-2608-010', paidOn: '2026-10-30', amountSen: 100000, customerName: 'Lim' }),
      pay({ id: 'y', docNo: '2990-SO-2611-035', paidOn: '2026-11-01', amountSen: 90000, customerName: 'Ng' }),
      pay({ id: 'z', docNo: '2990-SO-2610-060', paidOn: '2026-11-02', amountSen: 60000, customerName: 'Tan' }),
    ]);
    expect(d!.bucket).toBe('UNMATCHED');
    expect(d!.candidates).toEqual([]);
    expect(d!.suggested).toEqual([]);
    expect(d!.clue).toMatch(/no Online payment of RM 3,500\.00/);
  });

  it('a set with an order whose customer is unknown is not offered either', () => {
    const [d] = matchStatement(hlb, [qrLine({ grossSen: 350000, netSen: 350000 })], [], new Set(), [
      pay({ id: 'a', docNo: 'SO-A', paidOn: '2026-10-31', amountSen: 200000, customerName: 'Tan Ah Kow' }),
      pay({ id: 'b', docNo: 'SO-B', paidOn: '2026-10-31', amountSen: 150000, customerName: null }),
    ]);
    expect(d!.bucket).toBe('UNMATCHED');
  });

  it('a card line beside it never takes the Online payment', () => {
    const [card, qr] = matchStatement(hlb, [row({ lineNo: 17, txnDate: '2026-10-31', ref: '501995', grossSen: 324000, netSen: 320760, feeSen: 3240 }), qrLine()], [], new Set(), [jenny]);
    expect(card!.candidates).toEqual([]);
    expect(card!.suggested).toEqual([]);
    expect(card!.bucket).toBe('UNMATCHED');
    expect(qr!.suggested.map((p) => p.id)).toEqual(['jenny']);
  });
});
