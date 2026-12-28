import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { STATUS_TONES } from "../../../shared/src/vendor/scm/lib/status-pill";
import { chipStyle, LABEL_PALETTE } from "../pages/MailCenter/mail-labels";
import { CANCEL_TONE } from "../vendor/scm/lib/amendment-queue-rows";
import { flowCardTone } from "../vendor/scm/lib/flow-card-tone";
import { FLOW_NODE_META } from "../vendor/scm/lib/flow-node-meta";
import type { FlowNodeType } from "../vendor/scm/lib/flow-queries";
import { FROZEN_LINE_LABEL_STYLE } from "../vendor/scm/lib/so-frozen-line-style";

const dir = resolve(process.cwd(), "src/mobile");
const files = readdirSync(dir).filter(
  (name) => /\.(tsx?|css)$/.test(name) && !name.includes(".test.") && name !== "MobileLogin.tsx",
);
const theme = readFileSync(resolve(process.cwd(), "src/theme.css"), "utf8");

const LIGHT_FILL = /background(?:-color|Color)?: ?["']?#(?:fff|[ef][0-9a-f]{5})\b/i;
const LIGHT_LINE = /^(?!.*hzSpin).*\bborder[\w-]*: ?(?:[^,;}]*["'`])?(?:[\d.]+px \w+ )?#(?:fff|[c-f][0-9a-f]{5})\b/i;
const DARK_TEXT = /(?<![-\w])color: ?["']?#(?:11140f|0c3f39|414539|767b6e)\b/i;

const offenders = (pattern: RegExp) =>
  files.flatMap((name) =>
    readFileSync(resolve(dir, name), "utf8")
      .split("\n")
      .flatMap((line, i) => (pattern.test(line) ? [`${name}:${i + 1}`] : [])),
  );

describe("phone screens follow dark mode", () => {
  it("reads the phone screens", () => {
    expect(files).toContain("mobile.css");
    expect(files.length).toBeGreaterThan(80);
  });

  it("has no light fill that stays light in dark mode", () => {
    expect(offenders(LIGHT_FILL)).toEqual([]);
  });

  it("has no light line, like the one above Privacy policy, that stays light in dark mode", () => {
    expect(offenders(LIGHT_LINE)).toEqual([]);
  });

  it("has no dark text that stays dark in dark mode", () => {
    expect(offenders(DARK_TEXT)).toEqual([]);
  });

  it("defines every dark-only colour the phone screens name", () => {
    const used = new Set(
      files.flatMap((name) => readFileSync(resolve(dir, name), "utf8").match(/--hz-dk-[\w-]+/g) ?? []),
    );
    expect([...used].filter((name) => !theme.includes(`${name}:`))).toEqual([]);
  });
});

const WHITE = /^(?:#fff|#ffffff|white)$/i;
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const LIGHT_IN_DARK_MODE =
  /var\(--(?:hz-dk-primary|hz-(?:dk|c)-(?:ink(?:-secondary|-muted|-soft)?|primary-ink|accent(?:-ink)?|synced|err|learning|warning-text|expired-text|festive-b|secondary-a|mark-(?:purple|blue)-ink)|c-green(?:-deep)?|gold|ink|ink2|mut|mut2|muted|green|red|amber|brand-d)\s*[,)]/;
const FOLLOWS_THEME = /^var\(--hz-dk-/;
const STAYS_DARK = /^var\(--(?:ink-dark|dark)\)$/;
const PAINT = /^(?:background|backgroundColor|color|border\w*|outline\w*|boxShadow|fill|stroke)$/;

type Guards = Map<string, boolean>;
type Definition = { node: ts.Node; property?: string };
type Definitions = Map<string, Definition[]>;

const luminance = (hex: string): number => {
  const full = hex.length === 4 ? hex.replace(/[0-9a-f]/gi, "$&$&") : hex;
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const assignment = (object: ts.ObjectLiteralExpression, ...names: string[]) =>
  object.properties.find(
    (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && names.includes(p.name.getText()),
  );

const textOf = (node: ts.Node): string => (ts.isStringLiteralLike(node) ? node.text : "");

const plainColour = (node: ts.Node, definitions: Definitions): string => {
  if (!ts.isIdentifier(node)) return textOf(node);
  const set = definitions.get(node.text) ?? [];
  return set.length === 1 && !set[0].property ? textOf(set[0].node) : "";
};

const note = (guards: Guards, condition: ts.Expression, value: boolean): Guards => {
  const negated = ts.isPrefixUnaryExpression(condition) && condition.operator === ts.SyntaxKind.ExclamationToken;
  return negated ? note(guards, condition.operand, !value) : guards.set(condition.getText(), value);
};

const known = (guards: Guards, condition: ts.Expression): boolean | undefined => {
  const negated = ts.isPrefixUnaryExpression(condition) && condition.operator === ts.SyntaxKind.ExclamationToken;
  if (!negated) return guards.get(condition.getText());
  const value = known(guards, condition.operand);
  return value === undefined ? undefined : !value;
};

function definitionsIn(source: ts.SourceFile): Definitions {
  const found: Definitions = new Map();
  const add = (name: string, definition: Definition) => found.set(name, [...(found.get(name) ?? []), definition]);
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isIdentifier(node.name)) add(node.name.text, { node: node.initializer });
      else if (ts.isObjectBindingPattern(node.name)) {
        for (const element of node.name.elements) {
          if (!ts.isIdentifier(element.name)) continue;
          add(element.name.text, { node: node.initializer, property: (element.propertyName ?? element.name).getText() });
        }
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name) add(node.name.text, { node });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function returnsOf(fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration): ts.Expression[] {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) found.push(node.expression);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fn.body, visit);
  return found;
}

function valuesOf(
  node: ts.Node,
  definitions: Definitions,
  guards: Guards,
  property: string | undefined,
  seen = new Set<ts.Node>(),
): string[] {
  const follow = (next: ts.Node, field: string | undefined) => valuesOf(next, definitions, guards, field, seen);
  if (ts.isStringLiteralLike(node)) return property ? [] : [node.text];
  if (ts.isTemplateExpression(node)) {
    return property ? [] : [node.getText(), ...node.templateSpans.flatMap((span) => follow(span.expression, undefined))];
  }
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return follow(node.expression, property);
  }
  if (ts.isConditionalExpression(node)) {
    const taken = known(guards, node.condition);
    if (taken === undefined) return [...follow(node.whenTrue, property), ...follow(node.whenFalse, property)];
    return follow(taken ? node.whenTrue : node.whenFalse, property);
  }
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return follow(node.right, property);
    if (operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken) {
      return [...follow(node.left, property), ...follow(node.right, property)];
    }
    return [];
  }
  if (ts.isIdentifier(node)) {
    return (definitions.get(node.text) ?? []).flatMap((definition) => {
      if (seen.has(definition.node)) return [];
      seen.add(definition.node);
      return follow(definition.node, definition.property ?? property);
    });
  }
  if (ts.isPropertyAccessExpression(node)) return follow(node.expression, node.name.text);
  if (ts.isElementAccessExpression(node) || ts.isCallExpression(node)) return follow(node.expression, property);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) {
    return returnsOf(node).flatMap((value) => follow(value, property));
  }
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((element) => follow(element, property));
  if (ts.isObjectLiteralExpression(node) && property) {
    const own = assignment(node, property);
    if (own) return follow(own.initializer, undefined);
    return node.properties.flatMap((row) => (ts.isPropertyAssignment(row) ? follow(row.initializer, property) : []));
  }
  return [];
}

function whenWhite(node: ts.Node, definitions: Definitions, guards: Guards = new Map(), depth = 0): Guards[] {
  if (ts.isParenthesizedExpression(node)) return whenWhite(node.expression, definitions, guards, depth);
  if (ts.isConditionalExpression(node)) {
    return [
      ...whenWhite(node.whenTrue, definitions, note(new Map(guards), node.condition, true), depth),
      ...whenWhite(node.whenFalse, definitions, note(new Map(guards), node.condition, false), depth),
    ];
  }
  if (ts.isIdentifier(node) && depth < 4) {
    return (definitions.get(node.text) ?? []).flatMap((definition) =>
      definition.property ? [] : whenWhite(definition.node, definitions, guards, depth + 1),
    );
  }
  return WHITE.test(textOf(node)) ? [guards] : [];
}

const attributeOf = (element: ts.JsxOpeningElement | ts.JsxSelfClosingElement, name: string) =>
  element.attributes.properties.find(
    (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name,
  );

function styleOf(element: ts.JsxOpeningElement | ts.JsxSelfClosingElement): ts.ObjectLiteralExpression | undefined {
  const given = attributeOf(element, "style")?.initializer;
  const value = given && ts.isJsxExpression(given) ? given.expression : undefined;
  return value && ts.isObjectLiteralExpression(value) ? value : undefined;
}

function fillBehind(element: ts.Node, guards: Guards): ts.Expression | undefined {
  let child = element;
  for (let node = element.parent; !ts.isSourceFile(node) && !ts.isJsxAttribute(node); child = node, node = node.parent) {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      node.right === child
    ) {
      note(guards, node.left, true);
    }
    if (ts.isConditionalExpression(node) && node.condition !== child) {
      note(guards, node.condition, node.whenTrue === child);
    }
    if (!ts.isJsxElement(node)) continue;
    const style = styleOf(node.openingElement);
    const fill = style && assignment(style, "background", "backgroundColor");
    if (fill) return fill.initializer;
  }
  return undefined;
}

function colourFaults() {
  const whiteOnFillThatTurnsLight = new Set<string>();
  const textLeftBehind = new Set<string>();
  const textChangesOnFixedFill = new Set<string>();
  const alphaAddedToColourName = new Set<string>();

  for (const name of files) {
    if (name.endsWith(".css")) continue;
    const source = ts.createSourceFile(name, readFileSync(resolve(dir, name), "utf8"), ts.ScriptTarget.Latest, true);
    const definitions = definitionsIn(source);
    const at = (node: ts.Node) => `${name}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
    const turnsLight = (fill: ts.Expression, guards: Guards) =>
      valuesOf(fill, definitions, guards, undefined).some((value) => LIGHT_IN_DARK_MODE.test(value));

    const comparePair = (fill: string, text: string, place: string) => {
      if (FOLLOWS_THEME.test(fill) && HEX.test(text) && luminance(text) < 0.2) textLeftBehind.add(place);
      if ((HEX.test(fill) || STAYS_DARK.test(fill)) && FOLLOWS_THEME.test(text)) textChangesOnFixedFill.add(place);
    };

    const visit = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const fill = assignment(node, "background", "backgroundColor", "bg");
        const text = assignment(node, "color", "col", "fg");
        if (fill && text) {
          if (whenWhite(text.initializer, definitions).some((guards) => turnsLight(fill.initializer, guards))) {
            whiteOnFillThatTurnsLight.add(at(text));
          }
          comparePair(plainColour(fill.initializer, definitions), plainColour(text.initializer, definitions), at(text));
        }
      }

      if (ts.isArrayLiteralExpression(node) && node.elements.length >= 2) {
        const [fill, text] = node.elements.map((element) => plainColour(element, definitions));
        if (LIGHT_IN_DARK_MODE.test(fill) && WHITE.test(text)) whiteOnFillThatTurnsLight.add(at(node));
        comparePair(fill, text, at(node));
      }

      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const style = styleOf(node);
        const fill = style && assignment(style, "background", "backgroundColor");
        const button = /["'`\s]btn["'`\s]/.test(attributeOf(node, "className")?.initializer?.getText() ?? "");
        if (button && fill && !assignment(style, "color") && turnsLight(fill.initializer, new Map())) {
          whiteOnFillThatTurnsLight.add(at(fill));
        }
        const text = style && assignment(style, "color");
        if (text && !fill) {
          for (const guards of whenWhite(text.initializer, definitions)) {
            const behind = fillBehind(node, guards);
            if (behind && turnsLight(behind, guards)) whiteOnFillThatTurnsLight.add(at(text));
          }
          const behind = fillBehind(node, new Map());
          if (behind) comparePair(plainColour(behind, definitions), plainColour(text.initializer, definitions), at(text));
        }
        for (const attribute of node.attributes.properties) {
          if (!ts.isJsxAttribute(attribute) || !/^(?:stroke|fill|color)$/.test(attribute.name.getText())) continue;
          const given = attribute.initializer;
          const value = given && ts.isJsxExpression(given) ? given.expression : given;
          if (!value) continue;
          for (const guards of whenWhite(value, definitions)) {
            const behind = fillBehind(node, guards);
            if (behind && turnsLight(behind, guards)) whiteOnFillThatTurnsLight.add(at(attribute));
          }
        }
      }

      if ((ts.isPropertyAssignment(node) || ts.isJsxAttribute(node)) && PAINT.test(node.name.getText()) && node.initializer) {
        const visitTemplates = (inner: ts.Node) => {
          if (
            ts.isTemplateExpression(inner) &&
            inner.templateSpans.some((span) => /^[0-9a-f]{2}(?![0-9a-z])/i.test(span.literal.text))
          ) {
            alphaAddedToColourName.add(at(inner));
          }
          ts.forEachChild(inner, visitTemplates);
        };
        visitTemplates(node.initializer);
      }

      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  return {
    whiteOnFillThatTurnsLight: [...whiteOnFillThatTurnsLight],
    textLeftBehind: [...textLeftBehind],
    textChangesOnFixedFill: [...textChangesOnFixedFill],
    alphaAddedToColourName: [...alphaAddedToColourName],
  };
}

describe("shared parts that the phone screens draw follow dark mode", () => {
  const shared = (path: string) => ({ path, text: readFileSync(resolve(process.cwd(), "src", path), "utf8") });
  const linesMatching = (sources: { path: string; text: string }[], pattern: RegExp) =>
    sources.flatMap(({ path, text }) =>
      text.split("\n").flatMap((line, i) => (pattern.test(line) ? [`${path}:${i + 1}`] : [])),
    );
  const dialogs = readdirSync(resolve(process.cwd(), "src/vendor/scm/components"))
    .filter((name) => name.endsWith(".tsx") && !name.includes(".test."))
    .map((name) => shared(`vendor/scm/components/${name}`));

  it("gives dialog text a dark-mode colour where its own name is defined nowhere", () => {
    for (const name of ["--c-danger", "--c-ink-2", "--c-ink-muted", "--c-muted"]) expect(theme).not.toContain(`${name}:`);
    expect(linesMatching(dialogs, /(?<![-\w])color: [^,}]*'var\(--c-(?:danger|ink-2|ink-muted|muted), ?#/)).toEqual([]);
  });

  it("keeps the delivery map panels, its notice and its arrival time readable", () => {
    const map = [shared("vendor/scm/components/SoDeliveryTracking.tsx")];
    expect(linesMatching(map, /(?:fixed inset-0|rounded-t-2xl|border-border)\b.* bg-white/)).toEqual([]);
    expect(linesMatching(map, /text-ink[^>]*background: (?:picked \? )?"rgb\(/)).toEqual([]);
    expect(linesMatching(map, /^(?!.*bg-white).*text-\[\d+px\] font-(?:semi)?bold[^>]*color: (?:TEAL\b|[^}]*"rgb\()/)).toEqual([]);
  });

  it("keeps the line samples under a map with several lorries visible on the dark panel", () => {
    const map = [shared("vendor/scm/components/SoDeliveryTracking.tsx")];
    expect(linesMatching(map, /<Legend\b.*: "#/)).toEqual([]);
  });

  it("keeps the wrong-approver button, the calendar status and the inbox count readable", () => {
    expect(linesMatching([shared("pages/scm-v2/WrongApproverFlagButton.tsx")], /color: "#8a5a00"/)).toEqual([]);
    expect(offenders(/color-mix\(in srgb, [^)]*%, ?white\)/)).toEqual([]);
    expect(offenders(/className="[^"]*\bbg-(?:err|synced|accent|ink|warning-text)\b[^"]*\btext-white\b/)).toEqual([]);
  });

  it("gives status, cancellation and mail label text a colour that follows the theme", () => {
    const text = [...Object.values(STATUS_TONES), CANCEL_TONE].map((tone) => tone.fg);
    expect(text.filter((colour) => !colour.startsWith("var(--"))).toEqual([]);
    const labels = LABEL_PALETTE.map((entry) => chipStyle(entry.value).color);
    expect(labels.filter((colour) => !colour.includes("--hz-dk-ink,"))).toEqual([]);
  });

  it("draws the customer signature on paper that stays white, because the saved ink stays dark", () => {
    const pad = shared("mobile/MobilePOD.tsx").text;
    expect(pad).toMatch(/const SIGNATURE_PAPER = "#ffffff"/);
    expect(pad).toMatch(/background: SIGNATURE_PAPER/);
  });
});

describe("a fill and what sits on it, in one component, change with the theme together", () => {
  const faults = colourFaults();

  it("keeps white text and icons, like the Last Mile Delivery stop number, on a fill that stays solid in dark mode", () => {
    expect(faults.whiteOnFillThatTurnsLight).toEqual([]);
  });

  it("changes fixed dark text when its fill follows the theme", () => {
    expect(faults.textLeftBehind).toEqual([]);
  });

  it("keeps text fixed on a header or disc that is dark in both themes", () => {
    expect(faults.textChangesOnFixedFill).toEqual([]);
  });

  it("tints with color-mix, because alpha digits after a var() name make the tint disappear in both themes", () => {
    expect(faults.alphaAddedToColourName).toEqual([]);
  });

  it("gives the shared request statuses a green that shows on a dark card", () => {
    const phoneDark = theme.match(/:root\[data-theme="dark"\] \.hz-m \{([^}]*)\}/)?.[1] ?? "";
    expect(phoneDark).toMatch(/--c-green:/);
    expect(phoneDark).toMatch(/--c-green-deep:/);
  });

  it("lets the locked-line label follow the theme", () => {
    expect(FROZEN_LINE_LABEL_STYLE.color).toMatch(/^var\(--hz-dk-ink-muted, /);
  });

  it("lets every Relationship Map card and its title follow the theme", () => {
    const tones = (Object.keys(FLOW_NODE_META) as FlowNodeType[]).flatMap((type) =>
      (["anchor", "linked", "pending"] as const).map((state) => flowCardTone(type, state)),
    );
    const colours = [...new Set(tones.flatMap((tone) => [tone.background, tone.accent]))];
    expect(colours.filter((colour) => !FOLLOWS_THEME.test(colour))).toEqual([]);
    const names = colours.flatMap((colour) => colour.match(/--hz-dk-[\w-]+/g) ?? []);
    expect(names.filter((name) => !theme.includes(`${name}:`))).toEqual([]);
  });

  it("lets the desktop Relationship Map windows follow the theme with their cards", () => {
    const fixedFill = /background(?:Color)?: ?["'](?:white|#[ef]|var\(--(?!hz-|c-)[\w-]+, ?#[ef])/i;
    const sources = [
      "vendor/scm/components/DocumentFlowModal.tsx",
      "vendor/scm/components/RelationshipMapButton.tsx",
      "components/scm-v2/DocumentRelationshipMapModal.tsx",
      "components/scm-v2/ConsignmentRelationshipMap.tsx",
    ].map((path) => ({ path, text: readFileSync(resolve(process.cwd(), "src", path), "utf8") }));
    const left = sources.flatMap(({ path, text }) =>
      text.split("\n").flatMap((line, i) => (fixedFill.test(line) ? [`${path}:${i + 1}`] : [])),
    );
    expect(left).toEqual([]);
    const names = sources.flatMap(({ text }) => text.match(/--hz-dk-[\w-]+/g) ?? []);
    expect(names.filter((name) => !theme.includes(`${name}:`))).toEqual([]);
  });
});
