// The tool that moves posted supplier payments to the supplier whose bills they
// pay (scripts/move-vouchers-to-supplier.mjs). Pinned here: which vouchers it
// may touch, that one refusal stops the whole run, that only the supplier and
// its name change, and that the two balances move by the payments and no more
// (owner 2026-12-19: 「帮我改」, names only, amounts and days stay).
import { describe, expect, it } from 'vitest';
import { balanceProblems, moveShapeProblems, parseVoucherList, planVoucherSupplierMove, readSupplierCode, renameIn } from '../scripts/lib/voucher-supplier-move.mjs';

const CONTROLS = { AP: '400-0000', AP_OTHER: '405-0000' };
const ALPHA = { id: 's-alpha', code: '400-X001', name: 'ALPHA MAKING SDN. BHD.' };
const BETA = { id: 's-beta', code: '400-X002', name: 'BETA TRADING SDN. BHD.' };

/** One posted prepayment of 100.00 to ALPHA, as the app writes it. */
const voucher = (n, over = {}) => {
  const no = `T-PV-000${n}`;
  const payee = 'ALPHA MAKING SDN BHD';
  return {
    vouchers: [{
      id: `v${n}`, pv_number: no, voucher_date: `2026-01-0${n}`, payee_name: payee, supplier_id: ALPHA.id, status: 'POSTED', purpose: 'SUPPLIER_PAYMENT',
      currency: 'MYR', total_sen: 10000, credit_account_code: '310-0001', notes: 'PAYMENT FOR BILLS', pay_to_bank_name: 'A BANK', pay_to_account_no: '1', pay_to_account_name: payee,
      ...over.voucher,
    }],
    voucherLines: [{ id: `vl${n}`, pv_id: `v${n}`, description: `PREPAY 100.00 — ${payee}`, debit_account_code: '400-0000', amount_sen: 10000 }],
    journals: [{ id: `j${n}`, je_no: `JE-000${n}`, entry_date: `2026-01-0${n}`, source_doc_no: no, narration: `Payment voucher ${no} — ${payee}`, posted: true, reversed: false, ...over.journal }],
    journalLines: [
      { id: `jl${n}a`, journal_entry_id: `j${n}`, account_code: '400-0000', debit_sen: 10000, credit_sen: 0, party_code: ALPHA.code, party_name: ALPHA.name, notes: `prepay 100.00 — ${payee} — ${no}`, ...over.control },
      { id: `jl${n}b`, journal_entry_id: `j${n}`, account_code: '310-0001', debit_sen: 0, credit_sen: 10000, party_code: ALPHA.code, party_name: ALPHA.name, notes: `Payment to ${payee} — ${no}` },
    ],
    advances: [{ id: `a${n}`, pv_id: `v${n}`, supplier_id: ALPHA.id, amount_sen: 10000, applied_sen: 0, ...over.advance }],
    allocations: over.allocations ?? [],
    requests: over.requests ?? [],
  };
};

const ROWS = ['vouchers', 'voucherLines', 'journals', 'journalLines', 'advances', 'allocations', 'requests'];
const stateOf = (parts, over = {}) => ({
  fromCode: ALPHA.code, toCode: BETA.code, from: ALPHA, to: BETA, controls: CONTROLS,
  numbers: parts.flatMap((p) => p.vouchers.map((v) => v.pv_number)),
  ...Object.fromEntries(ROWS.map((k) => [k, parts.flatMap((p) => p[k])])),
  ...over,
});

/** The rows as they read once the planned move is written. */
const written = (state, plan) => {
  const after = structuredClone(state);
  for (const m of plan.moves) {
    Object.assign(after.vouchers.find((v) => v.id === m.pvId), { supplier_id: BETA.id, payee_name: BETA.name });
    for (const l of m.voucherLines) after.voucherLines.find((x) => x.id === l.id).description = l.description;
    after.journals.find((j) => j.id === m.journalId).narration = m.narration;
    for (const l of m.journalLines) Object.assign(after.journalLines.find((x) => x.id === l.id), { party_code: BETA.code, party_name: BETA.name, notes: l.notes });
    after.advances.find((a) => a.id === m.advanceId).supplier_id = BETA.id;
  }
  return after;
};

describe('reading what was typed', () => {
  it('reads voucher numbers, trimmed and upper-cased', () => {
    expect(parseVoucherList(' t-pv-0001, T-PV-0002 ,')).toEqual({ ok: true, numbers: ['T-PV-0001', 'T-PV-0002'] });
  });

  it('refuses an empty list, a number twice and a word that is no number', () => {
    expect(parseVoucherList('').ok).toBe(false);
    expect(parseVoucherList(undefined).ok).toBe(false);
    expect(parseVoucherList('T-PV-0001,t-pv-0001')).toMatchObject({ ok: false });
    expect(parseVoucherList('T-PV-0001,ALL')).toMatchObject({ ok: false });
  });

  it('reads a creditor code and nothing else', () => {
    expect(readSupplierCode(' 400-x001 ')).toBe('400-X001');
    expect(readSupplierCode('ALPHA')).toBeNull();
    expect(readSupplierCode(undefined)).toBeNull();
  });

  it('puts one name in place of the other and leaves every other text alone', () => {
    expect(renameIn('Payment to ALPHA — T-PV-0001', 'ALPHA', 'BETA')).toBe('Payment to BETA — T-PV-0001');
    expect(renameIn('Payment for bills', 'ALPHA', 'BETA')).toBe('Payment for bills');
    expect(renameIn(null, 'ALPHA', 'BETA')).toBeNull();
  });
});

describe('what moves', () => {
  it('moves each payment with its journal, its advance and the name it reads', () => {
    const plan = planVoucherSupplierMove(stateOf([voucher(1), voucher(2)]));
    expect(plan.refusals).toEqual([]);
    expect(plan.totalSen).toBe(20000);
    expect(plan.moves.map((m) => m.pvNumber)).toEqual(['T-PV-0001', 'T-PV-0002']);
    expect(plan.moves[0]).toMatchObject({
      pvId: 'v1', totalSen: 10000, payeeFrom: 'ALPHA MAKING SDN BHD', jeNo: 'JE-0001', advanceId: 'a1',
      narration: 'Payment voucher T-PV-0001 — BETA TRADING SDN. BHD.',
      voucherLines: [{ id: 'vl1', description: 'PREPAY 100.00 — BETA TRADING SDN. BHD.' }],
      journalLines: [
        { id: 'jl1a', notes: 'prepay 100.00 — BETA TRADING SDN. BHD. — T-PV-0001' },
        { id: 'jl1b', notes: 'Payment to BETA TRADING SDN. BHD. — T-PV-0001' },
      ],
    });
  });

  it('has nothing to do for a voucher already on the new supplier', () => {
    const plan = planVoucherSupplierMove(stateOf([voucher(1, { voucher: { supplier_id: BETA.id } }), voucher(2)]));
    expect(plan.already).toEqual(['T-PV-0001']);
    expect(plan.moves.map((m) => m.pvNumber)).toEqual(['T-PV-0002']);
    expect(plan.refusals).toEqual([]);
  });
});

describe('what it refuses', () => {
  const refusal = (over) => planVoucherSupplierMove(stateOf([voucher(1, over)])).refusals.join(' | ');

  it('stops the whole run when one voucher cannot move', () => {
    const plan = planVoucherSupplierMove(stateOf([voucher(1), voucher(2, { voucher: { status: 'CANCELLED' } })]));
    expect(plan.refusals).toEqual(['T-PV-0002: is CANCELLED, not POSTED']);
    expect(plan.moves).toEqual([]);
    expect(plan.totalSen).toBe(0);
  });

  it('refuses a number this company does not have', () => {
    expect(planVoucherSupplierMove(stateOf([voucher(1)], { numbers: ['T-PV-0009'] })).refusals.join()).toMatch(/0 vouchers with this number/);
  });

  it('refuses a voucher of another supplier, another kind or another currency', () => {
    expect(refusal({ voucher: { supplier_id: 's-gamma' } })).toMatch(/is not on 400-X001/);
    expect(refusal({ voucher: { purpose: 'EXPENSE' } })).toMatch(/not a supplier payment/);
    expect(refusal({ voucher: { currency: 'CNY' } })).toMatch(/only MYR/);
  });

  it('refuses a payment that has already paid a bill, from the voucher or from its advance', () => {
    expect(refusal({ allocations: [{ pv_id: 'v1' }] })).toMatch(/already pays 1 bill/);
    expect(refusal({ advance: { applied_sen: 1 } })).toMatch(/already used on a bill/);
    expect(refusal({ advance: { amount_sen: 9999 } })).toMatch(/not the whole voucher/);
  });

  it('refuses a payment made from a payment request', () => {
    expect(refusal({ requests: [{ pv_id: 'v1' }] })).toMatch(/payment request/);
  });

  it('refuses a voucher whose journal is reversed, on another supplier or short', () => {
    expect(refusal({ journal: { reversed: true } })).toMatch(/0 live journals/);
    expect(refusal({ control: { party_code: '400-X009' } })).toMatch(/a line that is not on 400-X001/);
    expect(refusal({ control: { debit_sen: 9000 } })).toMatch(/a different amount/);
  });

  it('refuses a supplier that is missing, the same one twice, or one on the other creditor control', () => {
    const one = [voucher(1)];
    expect(planVoucherSupplierMove(stateOf(one, { to: null })).refusals).toEqual(['no supplier 400-X002 in this company']);
    expect(planVoucherSupplierMove(stateOf(one, { toCode: ALPHA.code, to: ALPHA })).refusals).toEqual(['the two supplier codes are the same']);
    expect(planVoucherSupplierMove(stateOf(one, { toCode: '405-X002', to: { ...BETA, code: '405-X002' } })).refusals.join()).toMatch(/different creditor controls/);
  });
});

describe('reading it back', () => {
  const before = stateOf([voucher(1), voucher(2)]);
  const plan = planVoucherSupplierMove(before);
  const problemsAfter = (change) => {
    const after = written(before, plan);
    change(after);
    return moveShapeProblems(plan.moves, before, after);
  };

  it('finds nothing wrong when only the supplier and its name changed', () => {
    expect(problemsAfter(() => {})).toEqual([]);
  });

  it('finds a row left on the old supplier', () => {
    expect(problemsAfter((s) => { s.vouchers[0].supplier_id = ALPHA.id; })).toEqual(['T-PV-0001: the voucher is not on 400-X002']);
    expect(problemsAfter((s) => { s.journalLines[1].party_code = ALPHA.code; })).toEqual(['T-PV-0001: journal JE-0001 is not wholly on 400-X002']);
    expect(problemsAfter((s) => { s.advances[1].supplier_id = ALPHA.id; })).toEqual(['T-PV-0002: the advance is not on 400-X002']);
    expect(problemsAfter((s) => { s.journals[0].narration = before.journals[0].narration; })).toEqual(['T-PV-0001: a text does not read as planned']);
  });

  it('finds an amount, a day, an account or the bank paid into that moved', () => {
    const changed = ['T-PV-0001: something other than the supplier changed'];
    expect(problemsAfter((s) => { s.vouchers[0].total_sen = 1; })).toEqual(changed);
    expect(problemsAfter((s) => { s.vouchers[0].voucher_date = '2026-02-01'; })).toEqual(changed);
    expect(problemsAfter((s) => { s.vouchers[0].pay_to_account_name = BETA.name; })).toEqual(changed);
    expect(problemsAfter((s) => { s.journalLines[0].account_code = '405-0000'; })).toEqual(changed);
    expect(problemsAfter((s) => { s.journals[0].entry_date = '2026-02-01'; })).toEqual(changed);
  });

  it('moves the two balances by the payments and leaves the control as it was', () => {
    const was = { from: 50000, to: -80000, control: -900000 };
    expect(balanceProblems(was, { from: 30000, to: -60000, control: -900000 }, 20000)).toEqual([]);
    expect(balanceProblems(was, { from: 30000, to: -80000, control: -920000 }, 20000)).toHaveLength(2);
    expect(balanceProblems(was, was, 20000)).toHaveLength(2);
  });
});
