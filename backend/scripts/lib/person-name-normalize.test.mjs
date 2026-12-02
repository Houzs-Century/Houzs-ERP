/**
 * The proper-case rules behind normalize-fleet-crew-names.mjs, pinned.
 *
 * The point of the repair is that it tidies ONLY the SHOUTING all-caps names and
 * touches nothing else — never a plate, never a name already cased on purpose.
 * These tests hold that line:
 *   · an all-caps name becomes proper case, with bin/anak/binti lowercased;
 *   · a plate-named outsource driver (has a digit) is left exactly as is;
 *   · a name already carrying a lowercase letter is left exactly as is;
 *   · the rewrite is idempotent.
 *
 * node:test, zero deps, same as the sibling scripts/lib/*.test.mjs.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  capWord,
  isAllCaps,
  looksLikeCode,
  normalizeName,
  properPersonName,
} from "./person-name-normalize.mjs";

test("all-caps names become proper case", () => {
  assert.equal(properPersonName("SHOHAG"), "Shohag");
  assert.equal(properPersonName("NG KAR KHENG"), "Ng Kar Kheng");
  assert.equal(properPersonName("MD SUKKUR ALI"), "Md Sukkur Ali");
});

test("Malay / Indian connectors stay lowercase, but never when they lead", () => {
  assert.equal(properPersonName("ABD KHALID BIN TA ARIF"), "Abd Khalid bin Ta Arif");
  assert.equal(properPersonName("FASLIE ANAK DENNIS"), "Faslie anak Dennis");
  assert.equal(properPersonName("UMAR FARHAN BIN MD YUSOF"), "Umar Farhan bin Md Yusof");
  // A connector word as the FIRST token is a name there, so it is capitalised.
  assert.equal(properPersonName("BIN OSMAN"), "Bin Osman");
});

test("a plate-named outsource driver (has a digit) is left untouched", () => {
  for (const plate of ["MCF 3084", "PHG 5628", "W 1591 T"]) {
    assert.equal(properPersonName(plate), plate);
    assert.equal(normalizeName(plate).changed, false);
    assert.equal(looksLikeCode(plate), true);
  }
});

test("a name already carrying a lowercase letter is left untouched", () => {
  for (const name of ["Edward Thomas", "Vel Murugan", "PG WH Assistant", "Akbar Syafie"]) {
    assert.equal(properPersonName(name), name);
    assert.equal(normalizeName(name).changed, false);
  }
});

test("the rewrite is idempotent", () => {
  const once = properPersonName("ABD KHALID BIN TA ARIF");
  assert.equal(properPersonName(once), once);
  assert.equal(normalizeName(once).changed, false);
});

test("whitespace is collapsed only on a name that is rewritten", () => {
  assert.equal(properPersonName("NG   KAR  KHENG"), "Ng Kar Kheng");
  // untouched name keeps its bytes, odd spacing and all
  assert.equal(properPersonName("Edward  Thomas"), "Edward  Thomas");
});

test("edge inputs do not throw and report no change", () => {
  for (const v of ["", "   ", null, undefined, 42]) {
    assert.equal(normalizeName(v).changed, false);
  }
});

test("helpers behave as documented", () => {
  assert.equal(isAllCaps("SHOHAG"), true);
  assert.equal(isAllCaps("Shohag"), false);
  assert.equal(isAllCaps("MCF 3084"), true); // all-caps by letters, but a code
  assert.equal(capWord("o'brien"), "O'Brien");
  assert.equal(capWord("MD"), "Md");
});
