/* A question that leaving a field opens (`mustPick`, owner 2026-12-23: the Forecast P&L asks before All departments
   replaces what departments typed). The Enter, the Tab or the double click that left the field, or what is typed on,
   must not answer it: the card has the focus from the start, neither Enter alone nor a click beside the card answers,
   a button picked does; Esc is still no. A plain question keeps Enter as yes and a click beside it as no. A question with
   its own answers (owner 2026-12-29, the rows moved on a report: save, leave them, stay) has a button for each. */
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DialogProvider, useDialog, type DialogAnswer } from './useDialog';

const answered = vi.fn();
beforeEach(() => {
  answered.mockReset();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return () => { vi.useRealTimers(); };
});

function Form({ mustPick }: { mustPick: boolean }) {
  const { confirm } = useDialog();
  return (
    <>
      <input aria-label="Figure" onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        onBlur={() => { void confirm({ title: 'Replace it?', confirmLabel: 'Replace', cancelLabel: 'Keep', mustPick }).then(answered); }} />
      <input aria-label="Next" />
    </>
  );
}
const draw = (mustPick: boolean) => {
  render(<DialogProvider><Form mustPick={mustPick} /></DialogProvider>);
  screen.getByLabelText('Figure').focus();
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
};

const beside = () => screen.getByText('Replace it?').closest<HTMLElement>('.fixed')!;

describe('a question opened by leaving a field', () => {
  test('Enter, typed on and pressed again: it stays open, unanswered, and nothing goes into the next field', async () => {
    const user = draw(true);
    await user.keyboard('12{Enter}');
    const onTheCard = () => document.activeElement?.contains(screen.getByText('Replace it?'));
    expect(onTheCard()).toBe(true);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onTheCard()).toBe(true);
    await user.keyboard('34{Enter}{Enter}');
    expect(screen.getByText('Replace it?')).toBeTruthy();
    expect(answered).not.toHaveBeenCalled();
    expect([screen.getByLabelText<HTMLInputElement>('Figure').value, screen.getByLabelText<HTMLInputElement>('Next').value]).toEqual(['12', '']);
  });

  test('left with Tab, the focus is on the question, not on the next field', async () => {
    const user = draw(true);
    await user.keyboard('12{Tab}');
    expect(document.activeElement).not.toBe(screen.getByLabelText('Next'));
    expect(answered).not.toHaveBeenCalled();
  });

  test('a click beside the card, the second one of a double click, answers nothing', async () => {
    const user = draw(true);
    await user.keyboard('12{Enter}');
    await user.click(beside());
    expect(screen.getByText('Replace it?')).toBeTruthy();
    expect(answered).not.toHaveBeenCalled();
  });

  test('a button picked with the mouse or the keyboard answers; Esc is no', async () => {
    const user = draw(true);
    await user.keyboard('1{Enter}');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(answered.mock.calls).toEqual([[true]]);
    act(() => screen.getByLabelText('Figure').focus());
    await user.keyboard('2{Enter}');
    act(() => screen.getByRole('button', { name: 'Keep' }).focus());
    await user.keyboard('{Enter}');
    expect(answered.mock.calls).toEqual([[true], [false]]);
    act(() => screen.getByLabelText('Figure').focus());
    await user.keyboard('3{Enter}');
    await user.keyboard('{Escape}');
    expect(answered.mock.calls).toEqual([[true], [false], [false]]);
    expect(screen.queryByText('Replace it?')).toBeNull();
  });
});

test('any other question: Enter is yes, a click beside it no', async () => {
  const user = draw(false);
  act(() => screen.getByLabelText('Figure').blur());
  await user.click(beside());
  expect(answered.mock.calls).toEqual([[false]]);
  answered.mockReset();
  act(() => { screen.getByLabelText('Figure').focus(); screen.getByLabelText('Figure').blur(); });
  expect(screen.getByText('Replace it?')).toBeTruthy();
  await act(async () => { fireEvent.keyDown(document.body, { key: 'Enter' }); });
  expect(answered.mock.calls).toEqual([[true]]);
});

describe('a question with its own answers', () => {
  const ANSWERS: DialogAnswer<'stay' | 'lose' | 'save'>[] = [
    { value: 'stay', label: 'Stay', look: 'quiet' }, { value: 'lose', label: 'Leave', look: 'quiet' }, { value: 'save', label: 'Save and leave', look: 'primary' },
  ];
  function Ask() {
    const { choose } = useDialog();
    return <button type="button" onClick={() => { void choose({ title: 'Save it?', message: 'It is not saved.', answers: ANSWERS }).then(answered); }}>Go</button>;
  }
  const ask = async () => {
    render(<DialogProvider><Ask /></DialogProvider>);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole('button', { name: 'Go' }));
    act(() => { vi.advanceTimersByTime(100); });
    return user;
  };

  test('a button for each, in their order; the one picked is the answer', async () => {
    const user = await ask();
    expect(screen.getAllByRole('button').map((b) => b.textContent).filter(Boolean)).toEqual(['Go', 'Stay', 'Leave', 'Save and leave']);
    await user.click(screen.getByRole('button', { name: 'Leave' }));
    expect(answered.mock.calls).toEqual([['lose']]);
    expect(screen.queryByText('Save it?')).toBeNull();
  });

  test('the last has the focus, and Enter picks it once', async () => {
    const user = await ask();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save and leave' }));
    await user.keyboard('{Enter}');
    expect(answered.mock.calls).toEqual([['save']]);
  });

  test('closed without an answer, by Esc, the cross or a click beside it: none', async () => {
    const user = await ask();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Go' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Go' }));
    await user.click(screen.getByText('Save it?').closest<HTMLElement>('.fixed')!);
    expect(answered.mock.calls).toEqual([[null], [null], [null]]);
  });
});
