import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { DeliverBeforeText } from './DeliverBeforeText';
import { OVERDUE_CLASS } from '../../../lib/tableHighlight';

describe('DeliverBeforeText', () => {
  test('late shows the date in the overdue red, in place of the normal tone', () => {
    render(<DeliverBeforeText value="2026-12-20" late className="text-[12.5px]" toneClassName="text-ink-secondary" />);
    const el = screen.getByText('2026/12/20');
    expect(el.className).toContain(OVERDUE_CLASS);
    expect(el.className).not.toContain('text-ink-secondary');
    expect(el.getAttribute('data-deliver-before-late')).toBe('true');
  });

  test('on time keeps the normal tone', () => {
    render(<DeliverBeforeText value="2026-12-20" late={false} className={null} toneClassName="text-ink-secondary" />);
    const el = screen.getByText('2026/12/20');
    expect(el.className).not.toContain(OVERDUE_CLASS);
    expect(el.getAttribute('data-deliver-before-late')).toBeNull();
  });

  test('no date shows a dash and is never red', () => {
    render(<DeliverBeforeText value={null} late className={null} toneClassName={null} />);
    expect(screen.getByText('—').getAttribute('data-deliver-before-late')).toBeNull();
  });
});
