/* Owner 2026-11-18: the venue list squeezed each venue's name into a narrow
 * column, one word per line, because the name shared one row with the State /
 * City / Postcode / size fields. The name and the row menu now sit on their own
 * line and the fields go under them. */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../vendor/scm/lib/localities-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/localities-queries')>()),
  useLocalities: () => ({ data: [], isLoading: false }),
}));

import { VenueManagerRow, venueSavedMessage } from './VenueManagerRow';

describe('VenueManagerRow layout', () => {
  it('puts the venue name on its own line, not in the row of fields', () => {
    render(
      <ul>
        <VenueManagerRow v={{ id: 1, name: 'AEON BIG PUCHONG', state: 'Selangor', city: 'Puchong', postcode: '47100', size: null }} onPatch={() => {}} onRemove={() => {}} />
      </ul>,
    );
    const name = screen.getByText('AEON BIG PUCHONG');
    const size = screen.getByLabelText('Venue size');
    const fieldsRow = size.parentElement as HTMLElement;
    expect(fieldsRow.contains(name)).toBe(false);
    expect(name.className).toContain('truncate');
    expect(name.getAttribute('title')).toBe('AEON BIG PUCHONG');
  });
});

/* Owner 2026-12-10: a rename carries the venue's Showroom projects and showroom
 * warehouses with it; the editor says so, and the save says what followed. */
describe('renaming a venue', () => {
  it('says while renaming that Showroom projects and showroom warehouses follow', () => {
    const onPatch = vi.fn();
    const { container } = render(
      <ul>
        <VenueManagerRow v={{ id: 7, name: 'Showroom Old', state: null, city: null, postcode: null, size: null }} onPatch={onPatch} onRemove={() => {}} />
      </ul>,
    );
    expect(screen.queryByText(/Renaming also renames/)).toBeNull();
    fireEvent.click(container.querySelector('button[aria-haspopup="menu"]') as HTMLElement);
    fireEvent.click(screen.getByText('Edit'));
    expect(screen.getByText(/Renaming also renames this venue's Showroom projects/)).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue('Showroom Old'), { target: { value: 'Showroom New' } });
    fireEvent.click(screen.getByText('Save'));
    expect(onPatch).toHaveBeenCalledWith(7, { name: 'Showroom New' });
  });

  it('the save names what took the new name', () => {
    expect(venueSavedMessage({ ok: true })).toBe('Venue saved');
    expect(venueSavedMessage(undefined)).toBe('Venue saved');
    expect(venueSavedMessage({ ok: true, followed: { showroomProjects: 1, showroomWarehouses: 1 } }))
      .toBe('Venue renamed. Also renamed: 1 Showroom project, 1 showroom warehouse.');
    expect(venueSavedMessage({ ok: true, followed: { showroomProjects: 0, showroomWarehouses: 2 } }))
      .toBe('Venue renamed. Also renamed: 2 showroom warehouses.');
    expect(venueSavedMessage({ ok: true, followed: { showroomProjects: 0, showroomWarehouses: 0 } })).toBe('Venue renamed');
  });
});
