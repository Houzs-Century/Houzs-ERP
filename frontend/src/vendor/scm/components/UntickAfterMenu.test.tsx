import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { UntickAfterMenu } from './UntickAfterMenu';
import { UNTICK_AFTER_DEFAULT } from '../lib/dp-untick-after';

describe('UntickAfterMenu', () => {
  test('the button carries no count and the list opens on click', () => {
    render(<UntickAfterMenu prefs={UNTICK_AFTER_DEFAULT} onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /^Untick after$/ })).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Untick after/ }));
    expect(screen.getByRole('menu', { name: 'Untick after' })).toBeTruthy();
  });

  test('lists the five switchable actions, all off by default', () => {
    render(<UntickAfterMenu prefs={UNTICK_AFTER_DEFAULT} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Untick after/ }));
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes).toHaveLength(5);
    expect(boxes.every((b) => !b.checked)).toBe(true);
    for (const label of ['Colour mark', 'Clear colour', 'Copy crew', 'Paste crew', 'Schedule']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
  });

  test('ticking a switch saves only that switch', () => {
    const onChange = vi.fn();
    render(<UntickAfterMenu prefs={UNTICK_AFTER_DEFAULT} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Untick after/ }));
    fireEvent.click(screen.getByLabelText('Paste crew'));
    expect(onChange).toHaveBeenCalledWith({ ...UNTICK_AFTER_DEFAULT, pasteCrew: true });
  });

  test('says which actions always untick', () => {
    render(<UntickAfterMenu prefs={UNTICK_AFTER_DEFAULT} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Untick after/ }));
    expect(screen.getByText('Send, Sync to Connect and Transfer to DO always untick.')).toBeTruthy();
  });
});
