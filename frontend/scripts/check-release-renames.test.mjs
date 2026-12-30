import assert from "node:assert/strict";
import { test } from "node:test";
import { median, renamedByEach } from "./check-release-renames.mjs";

const renamed = (files) => Object.fromEntries(renamedByEach(files).map((c) => [c.name, c.renamed]));

test("a page that only the page list names renames itself and the list", () => {
  const files = { "core.js": "x", "list.js": 'import{a}from"./core.js";import(`./page.js`)', "page.js": 'import{a}from"./core.js";' };
  assert.deepEqual(renamed(files), { "core.js": 3, "list.js": 1, "page.js": 2 });
});

test("a shared file that names the pages renames them all", () => {
  const files = { "core.js": "import(`./a.js`);import(`./b.js`)", "a.js": 'import{c}from"./core.js";', "b.js": 'import{c}from"./core.js";' };
  assert.deepEqual(renamed(files), { "core.js": 3, "a.js": 3, "b.js": 3 });
});

test("the typical file is the middle one", () => {
  assert.equal(median([1, 900, 2]), 2);
  assert.equal(median([]), 0);
});
