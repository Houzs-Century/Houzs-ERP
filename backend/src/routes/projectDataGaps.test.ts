// The books-gap scan's date window. Pinned so the grace period stays 1 day
// (owner 2026-11-30: the chat sales report is updated daily during a fair, so an
// event is chased the day after it ends, not three days after). A revert to a
// wider grace would silently stop flagging the newest ended events.
import { describe, expect, test } from 'vitest';
import { booksGapWindow } from './projectDataGaps';
import { todayMyt } from '../scm/lib/my-time';

describe('booksGapWindow', () => {
  test('chases events from the day after they end (1-day grace)', () => {
    const { to } = booksGapWindow();
    // An event ended yesterday is inside the window; one ended today is not.
    expect(to).toBe(todayMyt(-1));
    expect(todayMyt(-1) <= to).toBe(true); // ended yesterday: chased
    expect(todayMyt(0) <= to).toBe(false); // ended today: still has the day
  });

  test('from is the later of 120 days ago and the go-live date', () => {
    const { from } = booksGapWindow();
    expect(from >= '2026-09-01').toBe(true);
    expect(from >= todayMyt(-120)).toBe(true);
  });
});
