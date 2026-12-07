/* SearchCombo: changing a chosen value by typing (owner 2026-12-07: 我选了
   account，我要改时我要delete 到完再选关键字，我希望我点account打关键字就会可以选了).
   The name was selected only when the box gained focus, so a click on a box
   that already had it put the caret inside the old name and a typed word
   matched nothing. Pinned: a click on a chosen box, a pick and Esc all leave
   the whole name selected, so typing searches; a click mid-search keeps the
   search text. */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, test } from 'vitest';
import { SearchCombo, type ComboOption } from './SearchCombo';

const OPTIONS: ComboOption[] = [
  { value: '900-G001', label: '900-G001 · GOODS PURCHASE' },
  { value: '900-P001', label: '900-P001 · PACKING' },
  { value: '900-T001', label: '900-T001 · TRANSPORT IN' },
  { value: '900-T002', label: '900-T002 · TRANSPORT OUT' },
];

function Picker({ start }: { start: string }) {
  const [value, setValue] = useState(start);
  return <SearchCombo options={OPTIONS} value={value} onChange={setValue} aria-label="Account" />;
}

const box = () => screen.getByRole<HTMLInputElement>('combobox');
const shownOptions = () => screen.queryAllByRole('option').map((o) => o.textContent);

describe('SearchCombo: a chosen value is changed by typing', () => {
  test('a click on the box right after a pick selects the whole name and opens the list: the typed word searches', async () => {
    const user = userEvent.setup();
    render(<Picker start="900-G001" />);
    await user.click(box());
    await user.click(screen.getByRole('option', { name: '900-T001 · TRANSPORT IN' }));
    expect(box().value).toBe('900-T001 · TRANSPORT IN');
    expect(document.activeElement).toBe(box());
    expect(screen.queryByRole('listbox')).toBeNull();

    await user.click(box());
    expect(screen.queryByRole('listbox')).not.toBeNull();
    expect([box().selectionStart, box().selectionEnd]).toEqual([0, box().value.length]);
    await user.keyboard('pack');
    expect(box().value).toBe('pack');
    expect(shownOptions()).toEqual(['900-P001 · PACKING']);
  });

  test('after a pick by Enter the name stays selected, so typing straight away starts a new search', async () => {
    const user = userEvent.setup();
    render(<Picker start="" />);
    await user.click(box());
    await user.keyboard('trans{Enter}');
    expect(box().value).toBe('900-T001 · TRANSPORT IN');
    await user.keyboard('goods');
    expect(box().value).toBe('goods');
    expect(shownOptions()).toEqual(['900-G001 · GOODS PURCHASE']);
  });

  test('Esc puts the chosen name back, selected, so typing searches again', async () => {
    const user = userEvent.setup();
    render(<Picker start="900-G001" />);
    await user.click(box());
    await user.keyboard('zzz');
    expect(shownOptions()).toEqual([]);
    await user.keyboard('{Escape}');
    expect(box().value).toBe('900-G001 · GOODS PURCHASE');
    await user.keyboard('out');
    expect(box().value).toBe('out');
    expect(shownOptions()).toEqual(['900-T002 · TRANSPORT OUT']);
  });

  test('a click while searching only moves the caret: the search text is kept', async () => {
    const user = userEvent.setup();
    render(<Picker start="" />);
    await user.click(box());
    await user.keyboard('tra');
    await user.click(box());
    await user.keyboard('ns');
    expect(box().value).toBe('trans');
    expect(shownOptions()).toEqual(['900-T001 · TRANSPORT IN', '900-T002 · TRANSPORT OUT']);
  });
});
