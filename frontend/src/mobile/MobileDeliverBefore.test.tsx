import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { MobileDeliverBefore, MobilePoLineDeliverBefore } from './MobileDeliverBefore';

describe('phone Deliver Before', () => {
  test('late is marked and coloured red', () => {
    render(<MobileDeliverBefore text="20/12/2026" late style={null} />);
    expect(screen.getByText('20/12/2026').getAttribute('data-deliver-before-late')).toBe('true');
  });

  test('a PO line shows its SO Deliver Before, red when the line is planned later', () => {
    render(<MobilePoLineDeliverBefore line={{ delivery_date: '2026-12-22', so_deliver_by_date: '2026-12-20' }} header={{ expected_at: '2026-12-10' }} format={(d) => d} />);
    expect(screen.getByText('Deliver Before')).toBeTruthy();
    expect(screen.getByText('2026-12-20').getAttribute('data-deliver-before-late')).toBe('true');
  });

  test('a PO line with no SO Deliver Before shows nothing', () => {
    const { container } = render(<MobilePoLineDeliverBefore line={{ delivery_date: '2026-12-22', so_deliver_by_date: null }} header={{}} format={(d) => d} />);
    expect(container.textContent).toBe('');
  });
});
