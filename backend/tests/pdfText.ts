import { inflateSync } from "node:zlib";

/** The PDF file with its compressed streams opened. */
export const inflated = (pdf: Uint8Array): string =>
  Buffer.from(pdf)
    .toString("latin1")
    .replace(/stream\n([\s\S]*?)\nendstream/g, (whole, body: string) => {
      try {
        return `stream\n${inflateSync(Buffer.from(body, "latin1")).toString("latin1")}\nendstream`;
      } catch {
        return whole;
      }
    });

/** Every string drawn on the pages, decoded through the fonts' ToUnicode maps (glyph id → character). */
export function pdfText(pdf: Uint8Array): string {
  const raw = inflated(pdf);
  const map = new Map<string, string>();
  for (const block of raw.match(/beginbfchar([\s\S]*?)endbfchar/g) ?? []) {
    for (const m of block.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      map.set(m[1].toLowerCase().padStart(4, "0"), String.fromCodePoint(parseInt(m[2], 16)));
    }
  }
  const out: string[] = [];
  for (const m of raw.matchAll(/<([0-9a-fA-F]+)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj/g)) {
    if (m[1]) {
      let s = "";
      for (let i = 0; i < m[1].length; i += 4) s += map.get(m[1].slice(i, i + 4).toLowerCase()) ?? "?";
      out.push(s);
    } else out.push(m[2]);
  }
  return out.join("\n");
}
