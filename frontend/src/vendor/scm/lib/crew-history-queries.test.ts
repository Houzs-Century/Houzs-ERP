import { describe, expect, it } from 'vitest';
import { crewHistoryPath, crewRowRef, rowHasRun } from './crew-history-queries';

describe('crew check row helpers', () => {
  it('asks the server only for a row on a run', () => {
    expect(rowHasRun({ trip_id: null, trip_no: null })).toBe(false);
    expect(rowHasRun({ trip_id: 'abc', trip_no: null })).toBe(true);
    expect(rowHasRun({ trip_id: null, trip_no: 'T-1' })).toBe(true);
  });
  it('names SO, DP and service-case rows, and no project row', () => {
    expect(crewRowRef({ row_type: 'so', so_doc_no: 'HC-SO-1', assr_id: null, job_kind: null })).toEqual({ type: 'so', id: 'HC-SO-1' });
    expect(crewRowRef({ row_type: 'dp', so_doc_no: 'DP:1234', assr_id: null, job_kind: null })).toEqual({ type: 'dp', id: '1234' });
    expect(crewRowRef({ row_type: 'project', so_doc_no: 'P-1', assr_id: null, job_kind: null })).toBeNull();
    expect(crewHistoryPath({ row_type: 'so', so_doc_no: 'HC-SO-1', assr_id: null, job_kind: null })).toBe('/delivery-planning/crew-history?type=so&id=HC-SO-1');
  });
});
