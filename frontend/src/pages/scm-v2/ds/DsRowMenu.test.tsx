import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Printer } from 'lucide-react';
import { DsRowMenu, menuPlacement } from './DsRowMenu';

describe('Dead & Extra Stock row menu', () => {
  it('opens its items on click and runs the picked one', () => {
    const onClick = vi.fn();
    render(<table><tbody><tr><td><DsRowMenu title="Actions for HC-DS001" items={[{ icon: Printer, label: 'Print sticker', onClick }]} /></td></tr></tbody></table>);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for HC-DS001' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Print sticker' }));
    expect(onClick).toHaveBeenCalledOnce();
  });
  it('opens upward next to the bottom of the screen', () => {
    expect(menuPlacement({ top: 780, bottom: 800, right: 1400 }, { width: 1440, height: 820 }, 5).top).toBeLessThan(780);
    expect(menuPlacement({ top: 100, bottom: 120, right: 1400 }, { width: 1440, height: 820 }, 5).top).toBe(124);
  });
});
