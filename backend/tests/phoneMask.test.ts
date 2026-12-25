import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { frontDigits, maskPhone } from "../scripts/lib/phone-mask.mjs";
import { collapseDoubledMalaysianPrefix } from "../scripts/lib/phone-normalise.mjs";

describe("contact numbers in a workflow log", () => {
  it.each([["+60 12-345 6789", "+60 1x-xxx xxxx"], ["0123456789 / Zztest 陈", "012xxxxxxx / aaaaaa a"], ["", ""], [null, ""]])("%s is shown as %s", (value, shown) => {
    expect(maskPhone(value)).toBe(shown);
  });

  it("the front digits are enough to put a repaired number back", () => {
    for (const old of ["+6060123456789", "+600123456789"]) {
      const fixed = `+${collapseDoubledMalaysianPrefix(old.slice(1))}`;
      expect(fixed).toBe("+60123456789");
      expect(`+${frontDigits(old, fixed)}${fixed.slice(3)}`).toBe(old);
    }
  });

  it.each(["normalize-stored-phones", "find-wrong-country-phones", "repair-double-prefixed-phones"])("%s prints no stored value as it is", (name) => {
    const src = readFileSync(resolve(__dirname, `../scripts/${name}.mjs`), "utf8");
    expect(src).toContain("maskPhone(");
    const shown = src.split("\n").filter((l) => /\b(?:notice|note|warn|bad)\(/.test(l)).join("\n");
    expect(shown.match(/\$\{(?:JSON\.stringify\()?\w+\.(?:old|next|value|v|phone)\b/g)).toBeNull();
  });
});
