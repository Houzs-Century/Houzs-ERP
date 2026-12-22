import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { SearchCombo, type ComboOption } from './SearchCombo';

const OPTIONS: ComboOption[] = [
  { value: '', label: '— none —' },
  { value: 'd1', label: 'DRIVER ONE' },
  { value: 'd2', label: 'DRIVER TWO' },
];

function setup(clearable: boolean, start = 'd1') {
  const saved = vi.fn();
  function Picker() {
    const [value, setValue] = useState(start);
    return (
      <>
        <SearchCombo clearable={clearable} options={OPTIONS} value={value} onChange={(v) => { saved(v); setValue(v); }} aria-label="Driver" />
        <button type="button">elsewhere</button>
      </>
    );
  }
  render(<Picker />);
  return { user: userEvent.setup(), saved, box: screen.getByRole<HTMLInputElement>('combobox') };
}

describe('SearchCombo clearable: deleting the name means none', () => {
  test('Delete on the chosen name picks none at once, and only once', async () => {
    const { user, saved, box } = setup(true);
    await user.click(box);
    await user.keyboard('{Delete}{Delete}');
    expect(saved.mock.calls).toEqual([['']]);
    expect(box.value).toBe('— none —');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  test('Backspace saves nothing until the box is left empty', async () => {
    const { user, saved, box } = setup(true);
    await user.click(box);
    await user.keyboard('{Backspace}');
    expect(saved).not.toHaveBeenCalled();
    await user.click(screen.getByText('elsewhere'));
    expect(saved.mock.calls).toEqual([['']]);
  });

  test('Backspace, then a new name, saves only the new name', async () => {
    const { user, saved, box } = setup(true);
    await user.click(box);
    await user.keyboard('{Backspace}two{Enter}');
    await user.click(screen.getByText('elsewhere'));
    expect(saved.mock.calls).toEqual([['d2']]);
  });

  test('Esc keeps the name, and so does leaving a half-typed search', async () => {
    const { user, saved, box } = setup(true);
    await user.click(box);
    await user.keyboard('{Backspace}{Escape}');
    expect(box.value).toBe('DRIVER ONE');
    await user.keyboard('tw');
    await user.click(screen.getByText('elsewhere'));
    expect(box.value).toBe('DRIVER ONE');
    expect(saved).not.toHaveBeenCalled();
  });

  test('a picker that is not clearable keeps its value', async () => {
    const { user, saved, box } = setup(false);
    await user.click(box);
    await user.keyboard('{Delete}');
    await user.click(screen.getByText('elsewhere'));
    expect(box.value).toBe('DRIVER ONE');
    expect(saved).not.toHaveBeenCalled();
  });
});
