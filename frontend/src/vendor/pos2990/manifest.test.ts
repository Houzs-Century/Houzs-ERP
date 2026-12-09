import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import manifest from './manifest.json';

interface ManifestFile {
  path: string;
  source: string;
  sha256: string;
  replace?: { pos: string; erp: string }[];
}

const ROOT = resolve(__dirname, '../../../..');
const files = manifest.files as ManifestFile[];
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const count = (text: string, part: string) => text.split(part).length - 1;

describe("the ERP's copy of 2990's commission code", () => {
  it.each(files.map((f) => [f.path, f] as const))('%s is the POS file', (_path, f) => {
    let text = readFileSync(join(ROOT, f.path), 'utf8');
    for (const r of f.replace ?? []) {
      expect(count(text, r.erp)).toBe(1);
      text = text.replace(r.erp, () => r.pos);
    }
    expect(sha256(text)).toBe(f.sha256);
  });

  it('lists each copy once, with a hash', () => {
    expect(new Set(files.map((f) => f.path)).size).toBe(files.length);
    for (const f of files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
