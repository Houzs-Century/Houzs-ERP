/** Characters that can make shown text look like something else: control characters, line and paragraph separators, and the hidden ones (zero-width, direction marks and overrides, fillers, tag characters). The joiner and the variation selectors stay: emoji need them and they cannot move text. */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]|(?![\u200d\ufe00-\ufe0f])\p{Default_Ignorable_Code_Point}/u;
const UNSAFE_ALL = new RegExp(UNSAFE.source, "gu");
const UNSAFE_NOT_BREAKS = new RegExp(`(?![\\n\\t])(?:${UNSAFE.source})`, "gu");

const escaped = (c: string): string => {
  if (c === "\n") return "\\n";
  if (c === "\r") return "\\r";
  if (c === "\t") return "\\t";
  return Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join("");
};

/** Does this text hold a line break or a hidden character? */
export const hasUnsafeText = (t: string): boolean => UNSAFE.test(t);

/** Text on one card line, with every line break and hidden character written out (\n, \u202e), so it cannot start a line of its own or read as something else. */
export const oneLine = (t: string): string => t.replace(UNSAFE_ALL, escaped);

/** Text a person wrote over several lines: its line breaks stay, a hidden character is written out. */
export const manyLines = (t: string): string => t.replace(/\r\n?/g, "\n").replace(UNSAFE_NOT_BREAKS, escaped);

/** The same characters as spaces, for a name that must stay plain. */
export const spaced = (t: string): string => t.replace(UNSAFE_ALL, " ");
