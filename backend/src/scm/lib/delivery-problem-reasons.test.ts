import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROBLEM_REASONS, codeForNewReason, parseProblemReport, parseReattemptDate, planReasonSave, problemReasonLabel,
  type ProblemReason,
} from './delivery-problem-reasons';

describe('the built-in list', () => {
  it('is the five old kinds plus the failed-stop reasons, with Other last and needing a note', () => {
    expect(DEFAULT_PROBLEM_REASONS.map((r) => r.code)).toEqual(
      ['damaged', 'missing_part', 'wrong_item', 'customer_refused', 'not_delivered',
        'customer_not_home', 'refused_delivery', 'no_access', 'other'],
    );
    expect(DEFAULT_PROBLEM_REASONS.find((r) => r.code === 'other')?.needsNote).toBe(true);
    expect(DEFAULT_PROBLEM_REASONS.every((r) => r.active)).toBe(true);
  });
});

describe('a driver report', () => {
  const list: ProblemReason[] = [
    { code: 'damaged', label: 'Damaged', needsNote: false, active: true, sortOrder: 10 },
    { code: 'old', label: 'Old reason', needsNote: false, active: false, sortOrder: 20 },
    { code: 'other', label: 'Other', needsNote: true, active: true, sortOrder: 30 },
  ];

  it('needs at least one tick, from switched-on reasons only', () => {
    expect(parseProblemReport({ kinds: [] }, list)).toMatchObject({ ok: false, error: 'kind_required' });
    expect(parseProblemReport({ kinds: ['old'] }, list)).toMatchObject({ ok: false, error: 'invalid_kind' });
    expect(parseProblemReport({ kinds: ['damaged'] }, list)).toEqual({ ok: true, value: { kinds: ['damaged'], note: null } });
  });

  it('needs words when a ticked reason asks for them, and needs no photo', () => {
    expect(parseProblemReport({ kinds: ['other'] }, list)).toMatchObject({ ok: false, error: 'note_required' });
    expect(parseProblemReport({ kinds: ['other', 'damaged'], note: ' Leg broken ' }, list))
      .toEqual({ ok: true, value: { kinds: ['damaged', 'other'], note: 'Leg broken' } });
  });
});

describe('labels', () => {
  it('reads the company list, then the built-in list, then the code', () => {
    const list: ProblemReason[] = [{ code: 'damaged', label: 'Broken on arrival', needsNote: false, active: true, sortOrder: 10 }];
    expect(problemReasonLabel('damaged', list)).toBe('Broken on arrival');
    expect(problemReasonLabel('wrong_item', list)).toBe('Wrong item or colour');
    expect(problemReasonLabel('gone', list)).toBe('gone');
  });
});

describe('saving an edited list', () => {
  const current = DEFAULT_PROBLEM_REASONS.map((r) => ({ ...r }));

  it('keeps codes, adds a new reason with a code from its words, and orders by the edit', () => {
    const r = planReasonSave(current, [
      { code: 'damaged', label: 'Damaged', needsNote: false, active: true },
      { code: null, label: 'Gate locked', needsNote: false, active: true },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows[0]).toMatchObject({ code: 'damaged', sortOrder: 10 });
    expect(r.rows[1]).toMatchObject({ code: 'gate_locked', label: 'Gate locked', sortOrder: 20 });
  });

  it('never removes a reason: one left out of the edit is kept, switched off', () => {
    const r = planReasonSave(current, [{ code: 'damaged', label: 'Damaged', needsNote: false, active: true }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows.find((x) => x.code === 'other')).toMatchObject({ active: false });
    expect(r.rows).toHaveLength(current.length);
  });

  it('refuses an empty word, a repeated reason, an unknown code and a list with nothing on', () => {
    expect(planReasonSave(current, [{ code: null, label: '  ', needsNote: false, active: true }]).ok).toBe(false);
    expect(planReasonSave(current, [
      { code: 'damaged', label: 'Damaged', needsNote: false, active: true },
      { code: null, label: 'damaged', needsNote: false, active: true },
    ]).ok).toBe(false);
    expect(planReasonSave(current, [{ code: 'made_up', label: 'X', needsNote: false, active: true }]).ok).toBe(false);
    expect(planReasonSave(current, [{ code: 'damaged', label: 'Damaged', needsNote: false, active: false }]).ok).toBe(false);
    expect(planReasonSave(current, []).ok).toBe(false);
  });

  it('makes a new code unique', () => {
    expect(codeForNewReason('Damaged', new Set(['damaged']))).toBe('damaged_2');
    expect(codeForNewReason('!!!', new Set())).toBe('reason');
  });
});

describe('the re-attempt date of a failed stop', () => {
  it('is optional, today or later, and a real date', () => {
    expect(parseReattemptDate({}, '2026-12-10')).toEqual({ ok: true, value: null });
    expect(parseReattemptDate({ reattemptDate: '' }, '2026-12-10')).toEqual({ ok: true, value: null });
    expect(parseReattemptDate({ reattemptDate: '2026-12-10' }, '2026-12-10')).toEqual({ ok: true, value: '2026-12-10' });
    expect(parseReattemptDate({ reattemptDate: '2026-12-09' }, '2026-12-10')).toMatchObject({ ok: false, error: 'reattempt_date_past' });
    expect(parseReattemptDate({ reattemptDate: '12/12/2026' }, '2026-12-10')).toMatchObject({ ok: false, error: 'invalid_reattempt_date' });
    expect(parseReattemptDate({ reattemptDate: 20261212 }, '2026-12-10')).toMatchObject({ ok: false, error: 'invalid_reattempt_date' });
  });
});
