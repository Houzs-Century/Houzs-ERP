#!/usr/bin/env node
import sharp from 'sharp';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = resolve(dirname(fileURLToPath(import.meta.url)), '../public');
const BARS = [2, 3, 2, 2, 3];

function badge(size, share, inset) {
  const side = size * share;
  const at = size - side - size * inset;
  const unit = side / 26;
  const wide = BARS.reduce((sum, w) => sum + w, 0) + (BARS.length - 1) * 1.6;
  let x = at + (side - wide * unit) / 2;
  const bars = BARS.map((w) => {
    const bar = `<rect x="${x}" y="${at + unit * 7}" width="${w * unit}" height="${unit * 12}" fill="#fff"/>`;
    x += (w + 1.6) * unit;
    return bar;
  }).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect x="${at + unit}" y="${at + unit}" width="${side - unit * 2}" height="${side - unit * 2}" rx="${unit * 7}" fill="#1d9e75" stroke="#fff" stroke-width="${unit * 2}"/>${bars}</svg>`);
}

const ICONS = [
  { from: 'icon-512.png', size: 192, share: 0.44, inset: 0.02, to: 'scan-icon-192.png' },
  { from: 'icon-512.png', size: 180, share: 0.44, inset: 0.04, to: 'scan-icon-180.png' },
  { from: 'icon-512.png', size: 512, share: 0.44, inset: 0.02, to: 'scan-icon-512.png' },
  { from: 'icon-512-maskable.png', size: 512, share: 0.32, inset: 0.18, to: 'scan-icon-512-maskable.png' },
];

for (const { from, size, share, inset, to } of ICONS) {
  await sharp(resolve(PUBLIC, from)).resize(size, size).composite([{ input: badge(size, share, inset) }]).png().toFile(resolve(PUBLIC, to));
}
