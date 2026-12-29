/** A row of the finance table by its id; an open group's total is `total:<id>`. */
export const row = (id: string): HTMLElement => document.querySelector<HTMLElement>(`tr[data-row="${id}"]`)!;
/** The ids of the rows on the screen, in order. */
export const rowIds = (): string[] => [...document.querySelectorAll<HTMLElement>('tbody tr[data-row]')].map((r) => r.dataset.row!);

const textOf = (el: Element | undefined): string => (el ? el.textContent : '');
const cells = (id: string): HTMLElement[] => [...row(id).querySelectorAll<HTMLElement>('td[data-col]')].slice(1);
const part = (td: HTMLElement, at: 0 | 1): string => {
  const boxes = [...td.querySelectorAll<HTMLInputElement>('input')];
  const spans = [...td.querySelectorAll('[data-fit] > span')];
  if (boxes.length > 0) return boxes[at] ? boxes[at].value || boxes[at].placeholder : textOf(spans[0]);
  return spans.length > 0 ? textOf(spans[at]) : at === 0 ? td.textContent : '';
};
/** The figure a row shows in each column, typed or not, the Total first when there is one. */
export const figures = (id: string): string[] => cells(id).map((td) => part(td, 0));
/** The % beside each. */
export const shares = (id: string): string[] => cells(id).map((td) => part(td, 1));
/** The months' figures alone, without the Total. */
export const months = (id: string): string[] => cells(id).filter((td) => td.dataset.col !== 'T').map((td) => part(td, 0));
const cellsOn = (id: string, unit: string | null): HTMLElement[] => cells(id).filter((td) => (unit === null ? !td.dataset.col!.includes('|') : td.dataset.col!.startsWith(`${unit}|`)));
/** The figures in the columns of one showroom alone, where each has its own; null: in the Total's. */
export const figuresOn = (id: string, unit: string | null): string[] => cellsOn(id, unit).map((td) => part(td, 0));
/** The % beside each. */
export const sharesOn = (id: string, unit: string | null): string[] => cellsOn(id, unit).map((td) => part(td, 1));
/** The names in the table's head, row by row. */
export const headRows = (): string[][] =>
  [...document.querySelectorAll('thead tr')].map((tr) => [...tr.querySelectorAll('th')].map((th) => textOf(th.querySelector('[data-fit]') ?? th)));
/** The cell of a row in one column. */
export const cellAt = (id: string, column: string): HTMLElement => row(id).querySelector<HTMLElement>(`td[data-col="${column}"]`)!;

/** What a figure as printed is, in sen; nothing is 0. */
export const senOf = (text: string): number => {
  const n = Math.round(Number(text.replace(/[(),]/g, '')) * 100);
  return n === 0 ? 0 : text.startsWith('(') || text.startsWith('-') ? -Math.abs(n) : n;
};
