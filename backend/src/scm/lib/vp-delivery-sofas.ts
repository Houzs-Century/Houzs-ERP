import { orderSofaCellsForNewLines, type Cell, type Rot } from '../shared/sofa-build';
import { splitSofaCode } from '../shared/sofa-combo-pricing';

/** One sofa line of a delivery as scm.vp_deliveries_due hands it over; an absent key is blank in the ERP. */
export type VpDeliveryLine = {
  itemCode: string;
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
  const code = text(l.fabricCode);
  const label = text(l.colour);
  const name = code && label.toUpperCase().startsWith(code.toUpperCase()) ? label.slice(code.length).trim() : label;
  return /\bKIV\b/i.test(name) ? '' : name;
}

const legOf = (l: VpDeliveryLine): string => (/^default$/i.test(text(l.leg)) ? '' : inches(l.leg));

type Placed = Cell & { line: VpDeliveryLine };

function leftToRight(lines: VpDeliveryLine[]): Placed[] {
  const cells = lines.map((line, i): Placed => ({
    id: String(i),
    moduleId: splitSofaCode(line.itemCode).sizeCode,
    x: line.x ?? NaN,
    y: line.y ?? NaN,
    rot: (line.rot ?? 0) as Rot,
    line,
  }));
  const placed = cells.sort((a, b) => (a.line.cellIndex ?? Infinity) - (b.line.cellIndex ?? Infinity) || Number(a.id) - Number(b.id));
  return orderSofaCellsForNewLines(placed, '24') as Placed[];
}

function bySofa(lines: VpDeliveryLine[]): VpDeliveryLine[][] {
  const sofas: Array<{ model: string; build: string | null; lines: VpDeliveryLine[] }> = [];
  const modelOf = (l: VpDeliveryLine): string => `${l.orderNo ?? ''}|${splitSofaCode(l.itemCode).baseModel.toUpperCase()}`;
  for (const l of lines) {
    const model = modelOf(l);
    const build = l.buildKey ?? null;
    const own = sofas.find((s) => s.model === model && s.build === build);
    if (own) own.lines.push(l);
    else sofas.push({ model, build, lines: [l] });
  }
  return sofas.flatMap((s) => {
    const builds = sofas.filter((o) => o.model === s.model && o.build !== null);
    if (builds.length !== 1) return [s.lines];
    if (s.build === null) return [];
    const loose = sofas.find((o) => o.model === s.model && o.build === null);
    return [loose ? [...s.lines, ...loose.lines] : s.lines];
  });
}

/**
 * The sofas of one delivery, in the order's own order. Parts sharing a build are one sofa; a part with no build
 * belongs to the only sofa of its model on that order. Parts read left to right by the ERP's own rule (LHF,
 * middle, RHF, then where they stand on the plan), and values that differ within a sofa join as `28/24`.
 */
export function sofasOf(lines: VpDeliveryLine[]): VpDeliverySofa[] {
  return bySofa(lines).map((own) => {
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
