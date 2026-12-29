import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AboutFigures, DisplayTools, ToolbarPop } from './ToolbarPop';
import { ReportSwitch } from './reportParts';

const wide = window.matchMedia;
const onPhone = () => Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: query === '(max-width: 639px)', media: query, addEventListener: () => {}, removeEventListener: () => {} }) });
afterEach(() => { cleanup(); Object.defineProperty(window, 'matchMedia', { configurable: true, value: wide }); });

function Tools() {
  const [codes, setCodes] = useState(false);
  return <><p>the table</p><DisplayTools><ReportSwitch on={codes} onChange={setCodes}>Codes</ReportSwitch></DisplayTools></>;
}
const button = (name: string) => screen.getByRole('button', { name });
const pop = () => screen.queryByRole('dialog', { name: 'Display' });

/* Owner 2026-12-29: 「这里太密密麻麻了，要调整一下」. */
describe('what a toolbar button opens', () => {
  test('its tools are out of the way until it is pressed, and stay while they are used', () => {
    render(<Tools />);
    expect(pop()).toBeNull();
    expect(button('Display').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button('Display'));
    const codes = within(pop()!).getByRole('switch', { name: 'Codes' });
    fireEvent.mouseDown(codes);
    fireEvent.click(codes);
    expect(within(pop()!).getByRole('switch', { name: 'Codes' }).getAttribute('aria-checked')).toBe('true');
    expect(button('Display').getAttribute('aria-expanded')).toBe('true');
  });

  test('a press outside it, its button again or Escape closes it; Escape hands the button back', () => {
    render(<Tools />);
    fireEvent.click(button('Display'));
    fireEvent.mouseDown(screen.getByText('the table'));
    expect(pop()).toBeNull();
    fireEvent.click(button('Display'));
    fireEvent.mouseDown(button('Display'));
    fireEvent.click(button('Display'));
    expect(pop()).toBeNull();
    fireEvent.click(button('Display'));
    expect(document.activeElement).toBe(pop());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(pop()).toBeNull();
    expect(document.activeElement).toBe(button('Display'));
  });

  test('the keyboard goes into it once it is seen: a browser gives nothing hidden the focus', () => {
    const seen: string[] = [];
    const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) { seen.push(`${this.getAttribute('role')} ${this.style.visibility}`.trim()); });
    render(<Tools />);
    fireEvent.click(button('Display'));
    fireEvent.scroll(window);
    focus.mockRestore();
    expect(seen).toEqual(['dialog']);
  });

  test('what is done once closes it by itself', () => {
    const done: string[] = [];
    render(<ToolbarPop label="Add month" look="" button="Add month">{(close) => <button type="button" onClick={() => { done.push('added'); close(); }}>Add</button>}</ToolbarPop>);
    fireEvent.click(button('Add month'));
    fireEvent.click(button('Add'));
    expect(done).toEqual(['added']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('on a phone, where the toolbar is behind Options already, the tools stand in the line', () => {
    onPhone();
    render(<Tools />);
    expect(screen.queryByRole('button', { name: 'Display' })).toBeNull();
    expect(screen.getByRole('switch', { name: 'Codes' })).toBeTruthy();
  });
});

test('what there is to know is behind the "i", a line each; with nothing to say there is none', () => {
  const { rerender } = render(<AboutFigures says={['The first thing.', 'The second.']} />);
  expect(screen.queryByText('The first thing.')).toBeNull();
  fireEvent.click(button('About these figures'));
  expect(within(screen.getByRole('dialog', { name: 'About these figures' })).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['The first thing.', 'The second.']);
  rerender(<AboutFigures says={[]} />);
  expect(screen.queryByRole('button')).toBeNull();
});
