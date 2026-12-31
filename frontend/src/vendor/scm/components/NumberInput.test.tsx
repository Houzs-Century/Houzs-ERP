
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test } from 'vitest';
import { NumberInput, cleanNumericText, parseNumericText, type NumberSign } from './NumberInput';

function Harness({ sign, decimal, initial, emptyAs }: { sign: NumberSign; decimal: boolean; initial: number | null; emptyAs: number | null }) {
  const [v, setV] = useState<number | null>(initial);
  return (
    <>
      <NumberInput value={v} sign={sign} decimal={decimal} aria-label="n" onValueChange={(n) => setV(n ?? emptyAs)} />
      <span data-testid="v">{String(v)}</span>
    </>
  );
}

const box = () => screen.getByLabelText('n') as HTMLInputElement;
const val = () => screen.getByTestId('v').textContent;

describe('NumberInput — leading zero and sign', () => {
  test('a leading zero does not stick: "0100" shows while focused, normalises to "100" on blur', () => {
    render(<Harness sign="unsigned" decimal={false} initial={0} emptyAs={0} />);
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: '0100' } });
    expect(box().value).toBe('0100');
    expect(val()).toBe('100');
    fireEvent.blur(box());
    expect(box().value).toBe('100');
  });

  test('unsigned refuses a typed minus', () => {
    render(<Harness sign="unsigned" decimal={false} initial={0} emptyAs={0} />);
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: '-5' } });
    expect(box().value).toBe('5');
    expect(val()).toBe('5');
  });

  test('signed keeps a lone "-" then commits a negative', () => {
    render(<Harness sign="signed" decimal={false} initial={1} emptyAs={0} />);
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: '-' } });
    expect(box().value).toBe('-');
    expect(val()).toBe('0');
    fireEvent.change(box(), { target: { value: '-5' } });
    expect(box().value).toBe('-5');
    expect(val()).toBe('-5');
  });

  test('decimal keeps one dot and drops a second', () => {
    render(<Harness sign="unsigned" decimal initial={0} emptyAs={0} />);
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: '0012.5' } });
    expect(box().value).toBe('0012.5');
    expect(val()).toBe('12.5');
    fireEvent.change(box(), { target: { value: '12.5.3' } });
    expect(box().value).toBe('12.53');
  });

  test('typing 2 . 5 key by key in a whole-number box keeps 2, never 25, and says so', () => {
    render(<Harness sign="unsigned" decimal={false} initial={1} emptyAs={0} />);
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: '2' } });
    for (const key of ['.', '5']) fireEvent.change(box(), { target: { value: box().value + key } });
    expect(box().value).toBe('2.5');
    expect(val()).toBe('2');
    fireEvent.blur(box());
    expect(box().value).toBe('2');
    expect(screen.getByRole('alert').textContent).toBe('Whole numbers only. Using 2.');
    fireEvent.change(box(), { target: { value: '3' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('1,000.00 pasted in a whole-number box is 1000 with no warning', () => {
    render(<Harness sign="unsigned" decimal={false} initial={1} emptyAs={0} />);
    fireEvent.change(box(), { target: { value: '1,000.00' } });
    expect(val()).toBe('1000');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('an empty box emits null; a nullable caller stays empty on blur', () => {
    render(<Harness sign="unsigned" decimal={false} initial={7} emptyAs={null} />);
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: '' } });
    expect(val()).toBe('null');
    fireEvent.blur(box());
    expect(box().value).toBe('');
  });

  test('an external change updates the box while it is not focused', () => {
    function Ext() {
      const [v, setV] = useState<number | null>(1);
      return (
        <>
          <NumberInput value={v} sign="unsigned" decimal={false} aria-label="n" onValueChange={(n) => setV(n ?? 0)} />
          <button type="button" onClick={() => setV(99)}>cap</button>
        </>
      );
    }
    render(<Ext />);
    expect(box().value).toBe('1');
    fireEvent.click(screen.getByText('cap'));
    expect(box().value).toBe('99');
  });
});

describe('cleanNumericText / parseNumericText', () => {
  test('unsigned int strips minus and dot', () => {
    expect(cleanNumericText('-1.5abc', 'unsigned', false)).toBe('1');
  });
  test('signed int keeps only a leading minus', () => {
    expect(cleanNumericText('1-2-3', 'signed', false)).toBe('123');
    expect(cleanNumericText('-1-2', 'signed', false)).toBe('-12');
  });
  test('decimal keeps a single dot', () => {
    expect(cleanNumericText('1.2.3', 'unsigned', true)).toBe('1.23');
  });
  test('mid-type tokens parse to null', () => {
    expect(parseNumericText('')).toBeNull();
    expect(parseNumericText('-')).toBeNull();
    expect(parseNumericText('.')).toBeNull();
    expect(parseNumericText('12')).toBe(12);
    expect(parseNumericText('-3.5')).toBe(-3.5);
  });
});

describe('NumberInput — stepper (DEV-62 line qty)', () => {
  function StepHarness({ initial }: { initial: number }) {
    const [v, setV] = useState<number | null>(initial);
    return (
      <>
        <NumberInput value={v} sign="unsigned" decimal={false} step={1} min={1} aria-label="n" onValueChange={setV} />
        <span data-testid="v">{String(v)}</span>
      </>
    );
  }

  test('the arrow buttons step the value and stop at min', () => {
    render(<StepHarness initial={1} />);
    const dec = screen.getByLabelText('Decrease') as HTMLButtonElement;
    expect(dec.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Increase'));
    fireEvent.click(screen.getByLabelText('Increase'));
    expect(val()).toBe('3');
    expect(box().value).toBe('3');
    fireEvent.click(dec);
    expect(val()).toBe('2');
  });

  test('ArrowUp / ArrowDown step while focused and the box text follows', () => {
    render(<StepHarness initial={2} />);
    fireEvent.focus(box());
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    expect(box().value).toBe('3');
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    expect(box().value).toBe('1');
    expect(val()).toBe('1');
  });

  test('typing still works on a stepper box', () => {
    render(<StepHarness initial={1} />);
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: '12' } });
    expect(val()).toBe('12');
  });

  test('no step prop renders no arrows', () => {
    render(<Harness sign="unsigned" decimal={false} initial={1} emptyAs={0} />);
    expect(screen.queryByLabelText('Increase')).toBeNull();
  });
});
