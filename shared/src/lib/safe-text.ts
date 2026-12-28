const JOINING_SCRIPT = "\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Mongolian}\\p{Script=Devanagari}\\p{Script=Bengali}\\p{Script=Gurmukhi}\\p{Script=Gujarati}\\p{Script=Oriya}\\p{Script=Tamil}\\p{Script=Telugu}\\p{Script=Kannada}\\p{Script=Malayalam}\\p{Script=Sinhala}";
const HIDDEN = "[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u2800\\ufff9-\\ufffb]|\\p{Default_Ignorable_Code_Point}";
const shown = (oneOf: string): string => `(?!${HIDDEN})[${oneOf}]`;

/** A letter or picture together with the joiner it needs, matched as a whole: an iPhone before iOS 16.4 cannot open a page that looks backwards in a pattern. */
const KEPT = [
  `${shown(JOINING_SCRIPT)}(?:${shown("\\p{M}")})*[\\u200c\\u200d]`,
  `${shown("\\p{Extended_Pictographic}")}\\ufe0f?\\u200d`,
  "\\p{Emoji_Modifier}\\u200d",
  `${shown("\\p{Extended_Pictographic}\\p{Script=Han}\\p{Sm}\\p{So}")}[\\ufe00-\\ufe0f]`,
  "[0-9#*]\\ufe0f(?=\\u20e3)",
  "\\p{Script=Han}[\\u{e0100}-\\u{e01ef}]",
  "\\u{1f3f4}[\\u{e0020}-\\u{e007e}]{0,6}[\\u{e0020}-\\u{e007f}]",
].join("|");

const KEPT_OR_HIDDEN = new RegExp(`(${KEPT})|${HIDDEN}`, "gu");
const replaceHidden = (t: string, write: (c: string) => string): string => t.replace(KEPT_OR_HIDDEN, (found: string, kept: string | undefined) => (kept === undefined ? write(found) : found));

const escaped = (c: string): string => {
  if (c === "\n") return "\\n";
  if (c === "\r") return "\\r";
  if (c === "\t") return "\\t";
  return Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join("");
};

/** Does this text hold a line break or a hidden character? */
export function hasUnsafeText(t: string): boolean {
  let found = false;
  replaceHidden(t, (c) => {
    found = true;
    return c;
  });
  return found;
}

/** Text on one card line, with every line break and hidden character written out (\n, \u202e), so it cannot start a line of its own or read as something else. */
export const oneLine = (t: string): string => replaceHidden(t, escaped);

/** Text a person wrote over several lines: its line breaks stay, a hidden character is written out. */
export const manyLines = (t: string): string => replaceHidden(t.replace(/\r\n?/g, "\n"), (c) => (c === "\n" || c === "\t" ? c : escaped(c)));

/** The same characters as spaces, for a name that must stay plain. */
export const spaced = (t: string): string => replaceHidden(t, () => " ");

/** A long text under its own label, each of its lines marked, so none of them passes for a line of the card. */
export const block = (label: string, t: string): string[] => (t.trim() ? [`${label}:`, ...manyLines(t).split("\n").map((l) => `| ${l}`)] : [`${label}: (empty)`]);

/** Text among others on one line: quoted when it holds what separates them, so it cannot pass for another field. */
export const among = (t: string): string => (/; |, |"| @ |->|: |^\(|\bRM\s?\d/.test(t) ? JSON.stringify(t) : t);
