import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { GeoapifyPlanCard } from './Trips';

const lorries = [{ id: 'lorry-1', plate: 'VBA 1234' }];
const noop = () => {};

describe('GeoapifyPlanCard', () => {
  it('scrolls itself into view when it appears, since it renders under the whole order table', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    render(<GeoapifyPlanCard date="2026-12-16" asked={[]} lorries={lorries} onClose={noop} reply={{ configured: false, ok: false }} />);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
  });

  it('tells the office to plan by hand when the daily quota is used up', () => {
    render(<GeoapifyPlanCard date="2026-12-16" asked={[]} lorries={lorries} onClose={noop}
      reply={{ configured: true, ok: false, reason: 'daily free plan limit reached, plan by hand' }} />);
    expect(screen.getByText(/No plan made: daily free plan limit reached, plan by hand/)).toBeTruthy();
  });

  it('says plan by hand when Geoapify is not set up', () => {
    render(<GeoapifyPlanCard date="2026-12-16" asked={[]} lorries={lorries} onClose={noop} reply={{ configured: false, ok: false }} />);
    expect(screen.getByText(/Plan by hand today/)).toBeTruthy();
  });

  it('lists each lorry by plate with its stops in order, and the stops left over', () => {
    render(<GeoapifyPlanCard date="2026-12-16" asked={[]} lorries={lorries} onClose={noop}
      reply={{ configured: true, ok: true, lorries: [{ lorryId: 'lorry-1', refs: ['SO-2', 'SO-1'] }], unrouted: ['SO-9'], notPlanned: [], ungeocoded: [] }} />);
    expect(screen.getByText('VBA 1234')).toBeTruthy();
    expect(screen.getByText(/SO-2 → SO-1/)).toBeTruthy();
    expect(screen.getByText(/No route found \(1\): SO-9/)).toBeTruthy();
    expect(screen.queryByText(/Not packed for this date/)).toBeNull();
  });

  it('names a ticked order the plan never mentions, e.g. one with no confirmed date or no zone', () => {
    render(<GeoapifyPlanCard date="2026-12-16" asked={['SO-1', 'SO-7']} lorries={lorries} onClose={noop}
      reply={{ configured: true, ok: true, lorries: [{ lorryId: 'lorry-1', refs: ['SO-1'] }], unrouted: [], notPlanned: [], ungeocoded: [] }} />);
    expect(screen.getByText(/Left out \(no confirmed date, no zone, or not found\) \(1\): SO-7/)).toBeTruthy();
  });
});
