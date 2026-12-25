import { beforeEach, describe, expect, it, vi } from 'vitest';

const createAssrCase = vi.fn();
const saveAttachment = vi.fn();
const logActivity = vi.fn();
vi.mock('../../services/assr', () => ({
  createAssrCase: (...a: unknown[]) => createAssrCase(...a),
  saveAttachment: (...a: unknown[]) => saveAttachment(...a),
  logActivity: (...a: unknown[]) => logActivity(...a),
}));
const notifyServiceCaseResponsible = vi.fn(async (..._a: unknown[]) => undefined);
vi.mock('../../services/assrNotify', () => ({ notifyServiceCaseResponsible: (...a: unknown[]) => notifyServiceCaseResponsible(...a) }));
const claimPodPhotos = vi.fn();
vi.mock('./pod-photo-claim', async (orig) => ({ ...(await orig<Record<string, unknown>>()), claimPodPhotos: (...a: unknown[]) => claimPodPhotos(...a) }));

import {
  parseDeliveryIssueBody, deliveryIssueComplaint, reportDeliveryIssue, createCaseForDeliveryIssue, listDeliveryIssues,
  deliveryIssueCaseDraft, deliveryIssuePhotoKey,
  parseIssuePhotoKeys, withReasonLabels, deliveryIssueCategory, type DeliveryIssueRow, type DeliveryIssueTarget,
} from './delivery-issue';
import { DEFAULT_PROBLEM_REASONS } from './delivery-problem-reasons';

type Call = { table: string; op: string; args: unknown[] };

function fakeSb(results: { insert?: unknown; update?: unknown; select?: unknown[]; load?: unknown } = {}) {
  const calls: Call[][] = [];
  const sb = {
    from(table: string) {
      const stmt: Call[] = [];
      calls.push(stmt);
      let op = 'select';
      const b: Record<string, unknown> = {};
      const rec = (name: string) => (...args: unknown[]) => {
        if (['insert', 'update', 'delete'].includes(name)) op = name;
        stmt.push({ table, op: name, args });
        return b;
      };
      for (const m of ['insert', 'update', 'delete', 'select', 'eq', 'in', 'or', 'order', 'limit']) b[m] = rec(m);
      b.single = async () => ({ data: op === 'insert' ? results.insert : results.update, error: null });
      b.maybeSingle = async () => ({ data: results.load ?? null, error: null });
      b.then = (res: (v: unknown) => unknown) => res({ data: op === 'select' ? (results.select ?? []) : null, error: null });
      return b;
    },
  };
  return { sb, calls };
}

type CtxOpts = {
  allowed?: number[] | undefined; active?: number; reporterName?: string | null;
  order?: Record<string, unknown>; categories?: Array<{ slug: string; name: string }>;
};

function ctx(sb: unknown, opts: CtxOpts = {}) {
  const vars: Record<string, unknown> = {
    supabase: sb,
    user: { id: 'staff-1' },
    houzsUser: { id: 42, name: 'Aimir' },
    allowedCompanyIds: 'allowed' in opts ? opts.allowed : [1],
    companyId: opts.active,
  };
  const DB = {
    prepare: (sql: string) => {
      const first = async () => {
        if (sql.includes('mfg_sales_orders')) return opts.order ?? null;
        return opts.reporterName !== undefined ? { name: opts.reporterName } : null;
      };
      return { bind: () => ({ first }), all: async () => ({ results: opts.categories ?? [] }) };
    },
  };
  return { get: (k: string) => vars[k], env: { DB } } as unknown as Parameters<typeof listDeliveryIssues>[0];
}

const DO_TARGET: DeliveryIssueTarget = {
  companyId: 1, deliveryOrderId: '11111111-1111-1111-1111-111111111111', doNumber: 'HC-DO-000100',
  soDocNo: 'HC-SO-000200', job: null,
};

const ISSUE_ROW = {
  id: 'iss-1', company_id: 1, delivery_order_id: '11111111-1111-1111-1111-111111111111',
  do_number: 'HC-DO-000100', so_doc_no: 'HC-SO-000200', source_type: null, source_id: null, leg: null,
  kinds: ['damaged'], note: 'Back panel cracked', photo_keys: ['slips/p1', 'slips/p2'],
  assr_case_id: null, assr_no: null, reported_by: 42, reported_at: '2026-11-16T02:00:00Z',
};

describe('parseDeliveryIssueBody', () => {
  it('needs at least one problem', () => {
    expect(parseDeliveryIssueBody({ kinds: [] })).toMatchObject({ ok: false, error: 'kind_required' });
    expect(parseDeliveryIssueBody(null)).toMatchObject({ ok: false, error: 'kind_required' });
  });
  it('refuses an unknown problem type', () => {
    expect(parseDeliveryIssueBody({ kinds: ['scratched'] })).toMatchObject({ ok: false, error: 'invalid_kind' });
  });
  it('needs a note when Other is ticked', () => {
    expect(parseDeliveryIssueBody({ kinds: ['other'], note: '  ' })).toMatchObject({ ok: false, error: 'note_required' });
    expect(parseDeliveryIssueBody({ kinds: ['other'], note: 'Leg wobbles' })).toMatchObject({ ok: true });
  });
  it('keeps the kinds in list order, de-duplicated', () => {
    const r = parseDeliveryIssueBody({ kinds: ['wrong_item', 'damaged', 'damaged'], photoKeys: ['slips/a'] });
    expect(r).toEqual({ ok: true, value: { kinds: ['damaged', 'wrong_item'], note: null, photoKeys: ['slips/a'], reattemptDate: null } });
  });
  it('caps the photos', () => {
    expect(parseDeliveryIssueBody({ kinds: ['damaged'], photoKeys: Array(11).fill('slips/x') })).toMatchObject({ ok: false, error: 'too_many_photos' });
  });
});

describe('deliveryIssueComplaint', () => {
  const said = (over: Partial<Parameters<typeof deliveryIssueComplaint>[0]> = {}) => deliveryIssueComplaint({
    where: 'HC-DO-1 (SO HC-SO-2)', kinds: ['damaged', 'missing_part'], note: 'Back panel cracked', reporter: 'Aimir',
    reportedOn: '2026/11/16', reasons: DEFAULT_PROBLEM_REASONS, outcome: 'delivered', ...over,
  });

  it('says the problem first, then who reported it, when and on which delivery', () => {
    expect(said().split('\n')).toEqual([
      'Damaged, Missing part: Back panel cracked',
      'Reported by the delivery crew (Aimir) on 2026/11/16, HC-DO-1 (SO HC-SO-2).',
      'The delivery was recorded as delivered with this issue.',
    ]);
  });

  it('leaves out what the report does not carry', () => {
    expect(said({ note: null, reporter: null, reportedOn: null }).split('\n').slice(0, 2)).toEqual([
      'Damaged, Missing part.',
      'Reported by the delivery crew, HC-DO-1 (SO HC-SO-2).',
    ]);
  });

  it('a held Problem says the delivery is not counted, and names a company reason', () => {
    const reasons = [...DEFAULT_PROBLEM_REASONS, { code: 'lift_broken', label: 'Lift broken', needsNote: false, active: true, sortOrder: 70 }];
    const t = said({ kinds: ['not_delivered', 'lift_broken'], note: null, reasons, outcome: 'held' });
    expect(t).toContain('Not delivered, goods back on lorry, Lift broken.');
    expect(t).toContain('not counted as delivered');
    expect(t).not.toContain('recorded as delivered');
  });

  it('a failed stop with the flow off says it did not go through', () => {
    const t = said({ kinds: ['customer_not_home'], note: null, outcome: 'not_delivered' });
    expect(t).toContain('Customer not home.');
    expect(t).toContain('recorded as not delivered');
  });
});

describe('parseIssuePhotoKeys', () => {
  it('caps the photos whichever list the kinds come from', () => {
    expect(parseIssuePhotoKeys({ photoKeys: ['slips/a'] })).toEqual({ ok: true, photoKeys: ['slips/a'] });
    expect(parseIssuePhotoKeys({})).toEqual({ ok: true, photoKeys: [] });
    expect(parseIssuePhotoKeys({ photoKeys: Array(11).fill('slips/x') })).toMatchObject({ ok: false, error: 'too_many_photos' });
  });
});

describe('reportDeliveryIssue', () => {
  beforeEach(() => {
    createAssrCase.mockReset(); saveAttachment.mockReset(); logActivity.mockReset();
    notifyServiceCaseResponsible.mockClear(); claimPodPhotos.mockReset();
    claimPodPhotos.mockResolvedValue({ ok: true, keys: ['slips/p1', 'slips/p2'] });
  });

  it('records the report with its photos on the POD, and opens NO service case', async () => {
    const { sb, calls } = fakeSb({ insert: ISSUE_ROW });
    const r = await reportDeliveryIssue(ctx(sb), DO_TARGET, { kinds: ['damaged'], note: null, photoKeys: ['slips/p1', 'slips/p2'], reattemptDate: null }, 'delivered');
    expect(r).toMatchObject({ ok: true, issue: { id: 'iss-1', assr_case_id: null } });

    expect(calls).toHaveLength(1);
    const insert = calls[0]!.find((x) => x.op === 'insert')!.args[0] as Record<string, unknown>;
    expect(insert).toMatchObject({ company_id: 1, delivery_order_id: DO_TARGET.deliveryOrderId, kinds: ['damaged'], photo_keys: ['slips/p1', 'slips/p2'] });
    expect(insert).not.toHaveProperty('holds_invoice');
    expect(createAssrCase).not.toHaveBeenCalled();
    expect(saveAttachment).not.toHaveBeenCalled();
    expect(notifyServiceCaseResponsible).not.toHaveBeenCalled();
    expect(calls.flat().some((x) => x.table === 'delivery_orders')).toBe(false);
  });

  it('refuses photos that are not the caller\'s uploads before saving anything', async () => {
    claimPodPhotos.mockResolvedValue({ ok: false, reason: 'not yours' });
    const { sb, calls } = fakeSb();
    const r = await reportDeliveryIssue(ctx(sb), DO_TARGET, { kinds: ['damaged'], note: null, photoKeys: ['slips/zz'], reattemptDate: null }, 'delivered');
    expect(r).toMatchObject({ ok: false, status: 400, error: 'photo_not_accepted' });
    expect(calls).toHaveLength(0);
    expect(createAssrCase).not.toHaveBeenCalled();
  });

  it('a job with no company is stamped with the caller\'s active company', async () => {
    const { sb, calls } = fakeSb({ insert: { ...ISSUE_ROW, id: 'iss-3', company_id: 2 } });
    await reportDeliveryIssue(ctx(sb, { allowed: [2], active: 2 }), {
      ...DO_TARGET, companyId: null, deliveryOrderId: null, doNumber: null, soDocNo: null,
      job: { sourceType: 'project', sourceId: '9', leg: 'SETUP' },
    }, { kinds: ['missing_part'], note: null, photoKeys: [], reattemptDate: null }, 'delivered');
    expect((calls[0]!.find((x) => x.op === 'insert')!.args[0] as Record<string, unknown>)).toMatchObject({
      company_id: 2, source_type: 'project', source_id: '9', leg: 'SETUP',
    });
    expect(createAssrCase).not.toHaveBeenCalled();
  });

  it('a Problem pressed before delivery holds the invoice', async () => {
    const { sb, calls } = fakeSb({ insert: { ...ISSUE_ROW, holds_invoice: true } });
    await reportDeliveryIssue(ctx(sb), DO_TARGET, { kinds: ['not_delivered'], note: null, photoKeys: [], reattemptDate: null }, 'held');
    expect(calls[0]!.find((x) => x.op === 'insert')!.args[0]).toMatchObject({ kinds: ['not_delivered'], holds_invoice: true, not_delivered: true });
  });

  it('a failed stop with the flow off is not delivered, keeps its re-attempt date and holds nothing', async () => {
    const { sb, calls } = fakeSb({ insert: { ...ISSUE_ROW, not_delivered: true } });
    await reportDeliveryIssue(ctx(sb), DO_TARGET, { kinds: ['customer_not_home'], note: null, photoKeys: [], reattemptDate: '2026-12-12' }, 'not_delivered');
    const insert = calls[0]!.find((x) => x.op === 'insert')!.args[0] as Record<string, unknown>;
    expect(insert).toMatchObject({ kinds: ['customer_not_home'], not_delivered: true, reattempt_date: '2026-12-12' });
    expect(insert).not.toHaveProperty('holds_invoice');
  });

  it('a delivered-with-issue report is not a failed stop', async () => {
    const { sb, calls } = fakeSb({ insert: ISSUE_ROW });
    await reportDeliveryIssue(ctx(sb), DO_TARGET, { kinds: ['damaged'], note: null, photoKeys: [], reattemptDate: null }, 'delivered');
    const insert = calls[0]!.find((x) => x.op === 'insert')!.args[0] as Record<string, unknown>;
    expect(insert).not.toHaveProperty('not_delivered');
    expect(insert).not.toHaveProperty('reattempt_date');
  });
});

const CATEGORIES = [
  { slug: 'incorrect_item_delivered', name: 'Incorrect Item (renamed)' },
  { slug: 'installation__assembly_issue', name: 'Handling (renamed)' },
  { slug: 'others', name: 'Others' },
];

describe('deliveryIssueCaseDraft', () => {
  beforeEach(() => {
    createAssrCase.mockReset(); saveAttachment.mockReset(); logActivity.mockReset();
    notifyServiceCaseResponsible.mockClear();
  });

  it('fills the form from the report and its order, and opens nothing', async () => {
    const { sb, calls } = fakeSb({ load: ISSUE_ROW });
    const r = await deliveryIssueCaseDraft(sb, ctx(sb, {
      reporterName: 'Aimir', categories: CATEGORIES,
      order: { debtor_name: 'Test Customer', phone: '0100000000', customer_so_no: 'REF-1', company_id: 1 },
    }), 'iss-1');
    expect(r).toEqual({ ok: true, draft: {
      id: 'iss-1', reported_on: 'HC-DO-000100', doc_no: 'HC-SO-000200',
      customer_name: 'Test Customer', phone: '0100000000', ref_no: 'REF-1',
      complaint_issue: 'Damaged: Back panel cracked\nReported by the delivery crew (Aimir) on 2026/11/16, HC-DO-000100 (SO HC-SO-000200).\nThe delivery was recorded as delivered with this issue.',
      issue_category: 'Handling (renamed)', photo_count: 2, assr_case_id: null, assr_no: null,
    } });
    expect(calls.flat().some((x) => ['insert', 'update', 'delete'].includes(x.op))).toBe(false);
    expect(createAssrCase).not.toHaveBeenCalled();
    expect(saveAttachment).not.toHaveBeenCalled();
    expect(notifyServiceCaseResponsible).not.toHaveBeenCalled();
  });

  it('a report on a job names the job, and an order it cannot read leaves the customer blank', async () => {
    const { sb } = fakeSb({ load: { ...ISSUE_ROW, delivery_order_id: null, do_number: null, source_type: 'assr', source_id: '12', leg: 'inspection' } });
    const r = await deliveryIssueCaseDraft(sb, ctx(sb), 'iss-1');
    expect(r).toMatchObject({ ok: true, draft: { reported_on: 'inspection job', doc_no: 'HC-SO-000200', customer_name: null, ref_no: null } });
    expect((r as { draft: { complaint_issue: string } }).draft.complaint_issue).toContain('2026/11/16, inspection job 12 (SO HC-SO-000200).');
  });

  it('names the case already opened for the report', async () => {
    const { sb } = fakeSb({ load: { ...ISSUE_ROW, assr_case_id: 55, assr_no: 'ASSR/2611-009' } });
    expect(await deliveryIssueCaseDraft(sb, ctx(sb), 'iss-1')).toMatchObject({ ok: true, draft: { assr_case_id: 55, assr_no: 'ASSR/2611-009' } });
  });

  it('404 when the report is not in the caller\'s companies, read inside them', async () => {
    const { sb, calls } = fakeSb({ load: null });
    expect(await deliveryIssueCaseDraft(sb, ctx(sb, { allowed: [2] }), 'iss-1')).toMatchObject({ ok: false, status: 404, error: 'not_found' });
    expect(calls[0]!.find((x) => x.op === 'in')!.args).toEqual(['company_id', [2]]);
  });
});

describe('deliveryIssuePhotoKey', () => {
  it('gives the report\'s own photo, inside the caller\'s companies', async () => {
    const { sb, calls } = fakeSb({ load: ISSUE_ROW });
    expect(await deliveryIssuePhotoKey(sb, ctx(sb), 'iss-1', 1)).toEqual({ ok: true, key: 'slips/p2' });
    expect(calls[0]!.find((x) => x.op === 'in')!.args).toEqual(['company_id', [1]]);
  });
  it('404 past the last photo, and for a report it cannot see', async () => {
    const own = fakeSb({ load: ISSUE_ROW }).sb;
    expect(await deliveryIssuePhotoKey(own, ctx(own), 'iss-1', 2)).toMatchObject({ ok: false, status: 404 });
    const other = fakeSb({ load: null }).sb;
    expect(await deliveryIssuePhotoKey(other, ctx(other), 'iss-1', 0)).toMatchObject({ ok: false, status: 404 });
  });
});

describe('createCaseForDeliveryIssue', () => {
  const FORM = {
    doc_no: 'HC-SO-000200', complaint_issue: 'Back panel cracked, checked by the office', issue_category: 'Handling (renamed)',
    items: [{ item_code: 'TABLE-TOP', item_description: 'Table top', qty: 1 }], ref_no: 'REF-1', company_id: 9,
  };
  beforeEach(() => {
    createAssrCase.mockReset(); saveAttachment.mockReset(); logActivity.mockReset();
    notifyServiceCaseResponsible.mockClear();
    createAssrCase.mockResolvedValue({ id: 77, assr_no: 'ASSR/2611-001' });
  });

  it('opens the case with what the office checked, files the POD photos, and links the report — company-scoped', async () => {
    const { sb, calls } = fakeSb({ load: ISSUE_ROW, update: { ...ISSUE_ROW, assr_case_id: 77, assr_no: 'ASSR/2611-001' } });
    const r = await createCaseForDeliveryIssue(sb, ctx(sb), 'iss-1', FORM, 99);
    expect(r).toMatchObject({ ok: true, caseId: 77, assrNo: 'ASSR/2611-001', issue: { assr_no: 'ASSR/2611-001' } });

    expect(createAssrCase.mock.calls[0]![1]).toEqual({
      ...FORM, delivery_order: 'HC-DO-000100', company_id: 1, created_by: 99,
    });
    expect(saveAttachment.mock.calls.map((a) => [a[1], a[2], a[5], a[6]])).toEqual([
      [77, 'slips/p1', 'complaint', 99], [77, 'slips/p2', 'complaint', 99],
    ]);
    expect(calls[0]!.find((x) => x.op === 'in')!.args).toEqual(['company_id', [1]]);
    const link = calls.find((stmt) => stmt.some((x) => x.op === 'update'))!;
    expect(link.find((x) => x.op === 'update')!.args[0]).toEqual({ assr_case_id: 77, assr_no: 'ASSR/2611-001' });
    expect(link.find((x) => x.op === 'in')!.args).toEqual(['company_id', [1]]);
    expect(calls.flat().some((x) => x.table === 'delivery_orders')).toBe(false);
  });

  it('keeps the report\'s own order whatever the form says, and takes the form\'s when the report has none', async () => {
    const own = fakeSb({ load: ISSUE_ROW, update: ISSUE_ROW }).sb;
    await createCaseForDeliveryIssue(own, ctx(own), 'iss-1', { ...FORM, doc_no: 'HC-SO-999999' }, 99);
    expect(createAssrCase.mock.calls[0]![1]).toMatchObject({ doc_no: 'HC-SO-000200' });
    const none = fakeSb({ load: { ...ISSUE_ROW, so_doc_no: null }, update: ISSUE_ROW }).sb;
    await createCaseForDeliveryIssue(none, ctx(none), 'iss-1', { ...FORM, doc_no: 'HC-SO-000300' }, 99);
    expect(createAssrCase.mock.calls[1]![1]).toMatchObject({ doc_no: 'HC-SO-000300', delivery_order: 'HC-DO-000100' });
  });

  it('tells the people responsible, once the case is open', async () => {
    const { sb } = fakeSb({ load: ISSUE_ROW, update: ISSUE_ROW });
    await createCaseForDeliveryIssue(sb, ctx(sb, { reporterName: 'Aimir' }), 'iss-1', FORM, 99);
    expect(notifyServiceCaseResponsible).toHaveBeenCalledTimes(1);
  });

  it('refuses a report that already has a case (no duplicate)', async () => {
    const { sb, calls } = fakeSb({ load: { ...ISSUE_ROW, assr_case_id: 55, assr_no: 'ASSR/2611-009' } });
    const r = await createCaseForDeliveryIssue(sb, ctx(sb), 'iss-1', FORM, 99);
    expect(r).toMatchObject({ ok: false, status: 409, error: 'already_linked' });
    expect(String((r as { reason: string }).reason)).toContain('ASSR/2611-009');
    expect(createAssrCase).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it('404 when the report is not in the caller\'s companies', async () => {
    const { sb } = fakeSb({ load: null });
    const r = await createCaseForDeliveryIssue(sb, ctx(sb, { allowed: [2] }), 'iss-1', FORM, 99);
    expect(r).toMatchObject({ ok: false, status: 404, error: 'not_found' });
    expect(createAssrCase).not.toHaveBeenCalled();
  });
});

describe('listDeliveryIssues', () => {
  it('reads only the caller\'s companies, matching any of the keys', async () => {
    const { sb, calls } = fakeSb({ select: [{ id: 'a' }] });
    const rows = await listDeliveryIssues(ctx(sb, { allowed: [1, 2] }), { soDocNos: ['HC-SO-1'], jobKeys: ['assr:12:delivery', 'bogus'] });
    expect(rows).toEqual([{ id: 'a', labels: [] }]);
    const stmt = calls[0]!;
    expect(stmt.find((x) => x.op === 'in')!.args).toEqual(['company_id', [1, 2]]);
    expect(stmt.find((x) => x.op === 'or')!.args[0]).toBe('so_doc_no.in.("HC-SO-1"),and(source_type.eq.assr,source_id.eq."12",leg.eq."delivery")');
  });
  it('a caller granted no company reads nothing', async () => {
    const { sb, calls } = fakeSb();
    await listDeliveryIssues(ctx(sb, { allowed: [] }), { soDocNos: ['HC-SO-1'] });
    expect(calls[0]!.find((x) => x.op === 'in')!.args).toEqual(['company_id', []]);
  });
  it('an empty filter makes no query', async () => {
    const { sb, calls } = fakeSb();
    expect(await listDeliveryIssues(ctx(sb), {})).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe('withReasonLabels', () => {
  const reasonsSb = (byCompany: Record<number, { data?: unknown[]; error?: { message: string } }>) => {
    const reads: number[] = [];
    const sb = {
      from: () => {
        let co = 0;
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = (_col: string, v: number) => { co = v; reads.push(v); return b; };
        b.order = () => b;
        b.then = (res: (v: unknown) => unknown) => res({ data: byCompany[co]?.data ?? [], error: byCompany[co]?.error ?? null });
        return b;
      },
    };
    return { sb: sb as unknown as Parameters<typeof withReasonLabels>[0], reads };
  };
  const row = (id: string, companyId: number | null, kinds: string[]) => ({ id, company_id: companyId, kinds }) as unknown as DeliveryIssueRow;

  it('names each report in its own company\'s words, reading each list once', async () => {
    const { sb, reads } = reasonsSb({
      1: { data: [{ code: 'gate_shut', label: 'Gate shut', needs_note: false, active: false, sort_order: 1 }] },
    });
    const out = await withReasonLabels(sb, [row('a', 1, ['gate_shut', 'not_delivered']), row('b', 1, ['gate_shut']), row('c', 2, ['other'])]);
    expect(out.map((r) => r.labels)).toEqual([['Gate shut', 'Not delivered, goods back on lorry'], ['Gate shut'], ['Other']]);
    expect(reads).toEqual([1, 2]);
  });

  it('a list that cannot be read falls back to the built-in words, never fails the read', async () => {
    const { sb } = reasonsSb({ 1: { error: { message: 'boom' } } });
    const out = await withReasonLabels(sb, [row('a', 1, ['not_delivered', 'made_up']), row('b', null, ['other'])]);
    expect(out.map((r) => r.labels)).toEqual([['Not delivered, goods back on lorry', 'made_up'], ['Other']]);
  });
});

describe('deliveryIssueCategory', () => {
  it('names who most likely caused what the crew ticked, in the standard names while the list cannot be read', () => {
    expect(deliveryIssueCategory(['missing_part', 'damaged'], [])).toBe('Handling damage(Transportation)');
    expect(deliveryIssueCategory(['wrong_item'], [])).toBe('Incorrect Item Delivered(Warehouse)');
    expect(deliveryIssueCategory(['missing_part'], [])).toBe('Missing / Short Items(Warehouse)');
    expect(deliveryIssueCategory(['customer_refused'], [])).toBe('Others(Customer)');
    expect(deliveryIssueCategory(['not_delivered', 'other'], [])).toBe('Others(Customer)');
  });

  it('takes the name Service Maintenance gives it, so the form can show it', () => {
    expect(deliveryIssueCategory(['damaged'], CATEGORIES)).toBe('Handling (renamed)');
    expect(deliveryIssueCategory(['customer_refused'], CATEGORIES)).toBe('Others');
    expect(deliveryIssueCategory(['damaged'], [...CATEGORIES, { slug: 'x', name: 'handling damage(transportation)' }])).toBe('handling damage(transportation)');
  });

  it('leaves it for the office to pick when the list has no such entry', () => {
    expect(deliveryIssueCategory(['missing_part'], CATEGORIES)).toBe('');
  });
});
