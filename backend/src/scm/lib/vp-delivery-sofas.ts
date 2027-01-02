import {
  normalizeCompartmentCode,
  orderSofaCellsForNewLines,
  orderSofaCellsLeftToRight,
  parseCompartmentStructure,
  sofaModuleHand,
  type Cell,
  type Rot,
} from '../shared/sofa-build';
import { splitSofaCode } from '../shared/sofa-combo-pricing';

/** One sofa line of a delivery as scm.vp_deliveries_due hands it over; an absent key is blank in the ERP. */
export type VpDeliveryLine = {
  itemCode: string;
  qty: number;
  modelId?: string;
  modelCode?: string;
  orderNo?: string;
  buildKey?: string;
  cellIndex?: number;
  x?: number;
  y?: number;
  rot?: number;
  seatSize?: string;
  fabricCode?: string;
  colour?: string;
  leg?: string;
  specials?: string[];
};

/** One sofa as the Venture Portal receives it. */
export type VpDeliverySofa = {
  modelId: string | null;
  modelCode: string;
  layout: string;
  parts: string[];
  seatSize: string;
  fabricCode: string;
  colour: string;
  leg: string;
  specials: string[];
};

const text = (v: string | undefined): string => (v ?? '').trim();
const inches = (v: string | undefined): string => text(v).replace(/[”“″]/g, '"');
const different = (values: string[]): string[] => [...new Set(values.filter(Boolean))];

function colourName(l: VpDeliveryLine): string {
  const code = text(l.fabricCode).toUpperCase();
  const label = text(l.colour).replace(/\s*\[[^\]]*\]/g, '');
  const afterItsCode = code && `${label} `.toUpperCase().startsWith(`${code} `) ? label.slice(code.length).trim() : label;
  const name = afterItsCode.replace(/^\S*-\d\S*\s*/, '');
  return /\b(KIV|TBC)\b/i.test(name) ? '' : name;
}

const legOf = (l: VpDeliveryLine): string => (/^default$/i.test(text(l.leg)) ? '' : inches(l.leg));

function partOf(l: VpDeliveryLine): string {
  const part = parseCompartmentStructure(normalizeCompartmentCode(splitSofaCode(l.itemCode).sizeCode));
  return part ? part.base + [part.mechanism, part.orientation].map((t) => (t ? `(${t})` : '')).join('') : '';
}

const isWholeSofa = (l: VpDeliveryLine): boolean => /^\d+(S|FT)\b/.test(partOf(l));
const hasArm = (l: VpDeliveryLine): boolean => sofaModuleHand(partOf(l)) !== 'MID';

type Placed = Cell & { line: VpDeliveryLine };

function leftToRight(lines: VpDeliveryLine[]): Placed[] {
  const cells = lines.map((line, i): Placed => ({
    id: String(i),
    moduleId: partOf(line),
    x: line.x ?? NaN,
    y: line.y ?? NaN,
    rot: (line.rot ?? 0) as Rot,
    line,
  })).sort((a, b) => (a.line.cellIndex ?? Infinity) - (b.line.cellIndex ?? Infinity) || Number(a.id) - Number(b.id));
  const seat = /\d+/.exec(text(lines[0]?.seatSize))?.[0] ?? '24';
  const alongThePlan = orderSofaCellsLeftToRight(cells, seat);
  return orderSofaCellsForNewLines(alongThePlan.map((c) => ({ ...c, x: NaN, y: NaN })), seat) as Placed[];
}

type Group = { model: string; key: string; loose: boolean; lines: VpDeliveryLine[] };

function bySofa(lines: VpDeliveryLine[]): VpDeliveryLine[][] {
  const groups: Group[] = [];
  const orders = different(lines.map((l) => l.orderNo ?? ''));
  const theOnlyOrder = orders.length === 1 ? orders[0] : '';
  lines.forEach((l, i) => {
    const model = `${l.orderNo ?? theOnlyOrder}|${splitSofaCode(l.itemCode).baseModel.toUpperCase()}`;
    const loose = !l.buildKey && !isWholeSofa(l);
    const key = l.buildKey ?? (loose ? `parts in ${text(l.fabricCode)}` : `line ${i}`);
    const own = groups.find((g) => g.model === model && g.key === key);
    if (own) own.lines.push(l);
    else groups.push({ model, key, loose, lines: [l] });
  });
  const homeOf = (g: Group): Group => {
    const sofas = groups.filter((o) => o.model === g.model && !o.loose);
    const only = g.loose && sofas.length === 1 ? sofas[0] : null;
    return only && !(only.lines.some(isWholeSofa) && g.lines.some(hasArm)) ? only : g;
  };
  return groups.filter((g) => homeOf(g) === g)
    .map((g) => [...g.lines, ...groups.filter((o) => o !== g && homeOf(o) === g).flatMap((o) => o.lines)]);
}

function eachSofa(lines: VpDeliveryLine[]): VpDeliveryLine[][] {
  const rounds = Math.max(...lines.map((l) => l.qty));
  const pieces = Array.from({ length: rounds }, (_, n) => lines.filter((l) => l.qty > n)).flat();
  const like = (l: VpDeliveryLine, among: VpDeliveryLine[]): number => among.filter((o) => o.itemCode === l.itemCode).length;
  const sofas = Math.min(...pieces.map((l) => like(l, pieces)));
  const one = pieces.filter((l, i) => like(l, pieces.slice(0, i)) < like(l, pieces) / sofas);
  return Array.from({ length: sofas }, () => one);
}

/**
 * The sofas of one delivery, in the order's own order. Parts sharing a build are one sofa. Without a build, a code
 * sold whole (2S, 3S) is a sofa by itself and the other parts of one model and fabric are one sofa, as the commission
 * count reads them; they go to the only sofa of their model when there is just one they can belong to. Quantity counts.
 *
 * Parts read from the left end to the right end of the plan at the sofa's own seat size, then by the ERP's rule for
 * hands (LHF first, RHF last), which is given no plan so that it keeps that order within a hand. A part keeps only
 * the words the ERP knows, because a one-off code carries the salesperson's remark. Values that differ within a
 * sofa join as `28/24`.
 */
export function sofasOf(lines: VpDeliveryLine[]): VpDeliverySofa[] {
  return bySofa(lines).flatMap(eachSofa).map((own) => {
    const parts = leftToRight(own);
    const from = (read: (l: VpDeliveryLine) => string): string => different(parts.map((p) => read(p.line))).join('/');
    const known = parts.find((p) => p.line.modelId)?.line;
    return {
      modelId: known?.modelId ?? null,
      modelCode: known?.modelCode ?? splitSofaCode(own[0].itemCode).baseModel,
      layout: parts.map((p) => p.moduleId.replace(/\((LHF|RHF)\)/g, '')).join(' + '),
      parts: parts.map((p) => p.moduleId),
      seatSize: from((l) => inches(l.seatSize)),
      fabricCode: from((l) => text(l.fabricCode)),
      colour: from(colourName),
      leg: from(legOf),
      specials: different(parts.flatMap((p) => (p.line.specials ?? []).map(text))),
    };
  });
}

/** Sofa codes that name no product model, so the office can see why a sofa went without one. */
export function codesWithoutModel(lines: VpDeliveryLine[]): string[] {
  return different(lines.filter((l) => !l.modelId).map((l) => l.itemCode));
}
