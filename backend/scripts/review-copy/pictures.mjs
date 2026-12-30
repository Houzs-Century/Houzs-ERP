// The invented pictures the seed's attachment rows point at. Drawn here, so no
// image file is kept in the repository: a flat panel with a darker scratch.
// No shebang: a test imports it.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";

// The app serves a file only when its key names the record it hangs on, so each key carries the id of its
// checklist item, and the seed makes the item with that id. Each demo company has its own two.
export const PICTURES = [
  { co: 1, itemId: 900001, key: "task-attach/900001/defect-table-top.png", colour: [176, 141, 96] },
  { co: 1, itemId: 900002, key: "task-attach/900002/defect-cushion.png", colour: [108, 130, 150] },
  { co: 2, itemId: 900003, key: "task-attach/900003/defect-table-top.png", colour: [164, 128, 104] },
  { co: 2, itemId: 900004, key: "task-attach/900004/defect-cushion.png", colour: [124, 142, 120] },
];

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

export function png([r, g, b], width = 480, height = 320) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const scratch = Math.abs(y - x / 2 - 60) < 4 && x > 90 && x < 390;
      rows.set(scratch ? [60, 45, 35] : [r, g, b], y * (width * 3 + 1) + 1 + x * 3);
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

export function writePicture(dir, { key, colour }) {
  const file = path.join(dir, path.basename(key));
  writeFileSync(file, png(colour));
  return file;
}
