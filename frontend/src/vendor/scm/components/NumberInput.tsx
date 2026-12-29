// ----------------------------------------------------------------------------
// NumberInput — a controlled numeric <input> that keeps its DISPLAYED text apart
// from the numeric value.
//
// The bug it removes (owner 2026-09-18, 全套系统): a plain
// `<input type="number" value={someNumber}>` re-derives its text from the parsed
// number, so React skips the DOM write whenever the parse is unchanged. Typing
// "0" in front of "100" leaves "0100" on screen (parse 100 === state 100), and a
// lone "-" parses to NaN and is wiped before a digit can follow. Binding the box
// to its own raw draft, parsed into the numeric value, fixes both.
//
// This is the non-money twin of MoneyInput (money keeps using MoneyInput, which
// already does the same thing with RM formatting). Use it for quantities,
// counts, digits, sort orders, rates, percentages — anything a user TYPES.
//
// `sign` is REQUIRED so each call site declares whether a minus may be typed:
// only Stock Adjustment qty is 'signed' (negative = decrease); every other field
// is 'unsigned' (positive-only). `decimal` is REQUIRED so each site declares
// whether a decimal point is allowed (rates/prices) or the field is an integer.
// ----------------------------------------------------------------------------

import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import styles from './NumberInput.module.css';

export type NumberSign = 'signed' | 'unsigned';

/** Keep only the characters the field allows: digits, an optional single leading
 *  minus (signed only), and an optional single dot (decimal only). */
export const cleanNumericText = (raw: string, sign: NumberSign, decimal: boolean): string => {
  if (!decimal) return cleanNumericText(raw, sign, true).split('.')[0]!;
  let s = raw.replace(/[^\d.-]/g, '');
  if (sign === 'signed') {
    const neg = s.startsWith('-');
    s = s.replace(/-/g, '');
    if (neg) s = `-${s}`;
  } else {
    s = s.replace(/-/g, '');
  }
  const dot = s.indexOf('.');
  if (dot !== -1) s = `${s.slice(0, dot + 1)}${s.slice(dot + 1).replace(/\./g, '')}`;
  return s;
};

/** "" and an in-progress "-", "." or "-." are not yet a number → null. */
export const parseNumericText = (text: string): number | null => {
  if (text === '' || text === '-' || text === '.' || text === '-.') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};

export const hasFraction = (text: string): boolean => /\.\d*[1-9]/.test(text);

const fmt = (value: number | null): string => (value == null ? '' : String(value));

export type NumberInputProps = {
  value: number | null;
  onValueChange: (value: number | null) => void;
  sign: NumberSign;
  decimal: boolean;
  className?: string;
  style?: CSSProperties;
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  'aria-label'?: string;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  onBlur?: () => void;
  onClick?: (e: MouseEvent<HTMLInputElement>) => void;
  step?: number;
  min?: number;
};

export const NumberInput = ({
  value, onValueChange, sign, decimal,
  className, style, placeholder, disabled, title, 'aria-label': ariaLabel, onKeyDown, onBlur, onClick, step, min,
}: NumberInputProps) => {
  const [draft, setDraft] = useState(() => fmt(value));
  const focused = useRef(false);
  const wholeOnlyId = useId();
  const [wasDecimalTyped, setWasDecimalTyped] = useState(false);
  const shouldShowWholeOnly = wasDecimalTyped && !decimal;

  const stepBy = (dir: 1 | -1) => {
    if (!step) return;
    let next = (value ?? 0) + dir * step;
    if (min != null && next < min) next = min;
    setDraft(fmt(next));
    setWasDecimalTyped(false);
    onValueChange(next);
  };

  useEffect(() => {
    if (focused.current) return;
    setDraft(fmt(value));
    setWasDecimalTyped(false);
  }, [value]);

  const input = (
    <input
      type="text"
      inputMode={decimal ? 'decimal' : 'numeric'}
      className={className}
      style={shouldShowWholeOnly ? { ...style, borderColor: 'var(--c-festive-b)' } : style}
      aria-describedby={shouldShowWholeOnly ? wholeOnlyId : undefined}
      aria-invalid={shouldShowWholeOnly || undefined}
      value={draft}
      placeholder={placeholder}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      onFocus={() => { focused.current = true; }}
      onChange={(e) => {
        const typedText = cleanNumericText(e.target.value, sign, true);
        setWasDecimalTyped(!decimal && hasFraction(typedText));
        setDraft(typedText);
        onValueChange(parseNumericText(decimal ? typedText : cleanNumericText(typedText, sign, false)));
      }}
      onBlur={() => { focused.current = false; setDraft(fmt(value)); onBlur?.(); }}
      onKeyDown={(e) => {
        if (step && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          stepBy(e.key === 'ArrowUp' ? 1 : -1);
        }
        onKeyDown?.(e);
      }}
      onClick={onClick}
    />
  );

  const wholeOnlyNote = shouldShowWholeOnly && (
    <span id={wholeOnlyId} role="alert" className={styles.wholeOnly}>
      Whole numbers only.{value != null && ` Using ${value}.`}
    </span>
  );
  if (!step) return <>{input}{wholeOnlyNote}</>;
  return (
    <>
    <span className={styles.stepWrap}>
      {input}
      <span className={styles.stepBtns}>
        <button type="button" tabIndex={-1} aria-label="Increase" disabled={disabled}
          onMouseDown={(e) => e.preventDefault()} onClick={() => stepBy(1)}>
          <ChevronUp size={10} />
        </button>
        <button type="button" tabIndex={-1} aria-label="Decrease"
          disabled={disabled || (min != null && (value ?? 0) <= min)}
          onMouseDown={(e) => e.preventDefault()} onClick={() => stepBy(-1)}>
          <ChevronDown size={10} />
        </button>
      </span>
    </span>
    {wholeOnlyNote}
    </>
  );
};
