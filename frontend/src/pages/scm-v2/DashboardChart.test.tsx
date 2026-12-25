import { describe, expect, test } from 'vitest';
import { axisNames } from './DashboardChart';

const said = (labels: string[], slot: number) => axisNames(labels, slot).map((x) => (x ? [x.text, x.year].filter(Boolean).join(' ') : ''));

describe('the names under a chart', () => {
  test('are written out where a column is wide enough', () => {
    expect(said(['Nov 2025', 'Dec 2025 *'], 90)).toEqual(['Nov 2025', 'Dec 2025 *']);
  });
  test('lose their year where it is tight, and say it once a year', () => {
    expect(said(['Nov 2025', 'Dec 2025', 'Jan 2026', 'Feb 2026 *', 'Mar 2026 (F)'], 40)).toEqual(['Nov 2025', 'Dec', 'Jan 2026', 'Feb*', 'Mar']);
    expect(said(['Q3 26', 'Q4 26 *'], 30)).toEqual(['Q3 26', 'Q4*']);
  });
  test('skip names where even a month is too wide, never the newest', () => {
    expect(said(['Jan 2026', 'Feb 2026', 'Mar 2026', 'Apr 2026'], 12)).toEqual(['', 'Feb 2026', '', 'Apr']);
  });
  test('a name that is not a month stays whole', () => {
    expect(said(['Week one of June', 'Week two of June'], 30)).toEqual(['Week one of June', 'Week two of June']);
  });
});
