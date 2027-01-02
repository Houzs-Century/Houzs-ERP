import ts from 'typescript';

export const ROW_CAP = 1000;
const WRITES = new Set(['insert', 'update', 'upsert', 'delete']);
const PAGERS = new Set(['paginateAll', 'paginateAfter', 'chunkIn', 'readAll', 'readAllIn', 'pageWithTruncation', 'readNewest']);
const MAX_HOPS = 6;

const nameOf = (e) =>
  ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : '';

const literal = (n) =>
  n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null;

const isFn = (n) =>
  ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);

function enclosing(node, test) {
  let n = node.parent;
  while (n && !test(n)) n = n.parent;
  return n ?? null;
}

const scopeOf = (node) => enclosing(node, (n) => ts.isBlock(n) || ts.isSourceFile(n) || isFn(n));

function numericConsts(sf) {
  const out = new Map();
  const visit = (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isNumericLiteral(n.initializer)) {
      out.set(n.name.text, Number(n.initializer.text.replace(/_/g, '')));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const describe = (method, call, consts) => {
  const [a0, a1] = call.arguments;
  const col = literal(a0);
  if (method === 'limit') {
    const n = a0 && ts.isNumericLiteral(a0) ? Number(a0.text.replace(/_/g, '')) : consts.get(a0?.getText()) ?? null;
    return { name: method, n, text: a0?.getText() ?? '' };
  }
  if (method === 'select') return { name: method, head: /head:\s*true/.test(a1?.getText() ?? '') };
  return { name: method, col, value: a1?.getText() ?? '' };
};

function follow(start, sf, consts, acc, hops, seen) {
  let cur = start;
  for (;;) {
    const p = cur.parent;
    if (!p) return;
    if (ts.isPropertyAccessExpression(p) && p.expression === cur) {
      if (p.parent && ts.isCallExpression(p.parent) && p.parent.expression === p) {
        acc.push(describe(p.name.text, p.parent, consts));
        cur = p.parent;
        continue;
      }
      return;
    }
    if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p)
      || ts.isConditionalExpression(p) || ts.isTypeAssertionExpression?.(p)) { cur = p; continue; }
    if (ts.isCallExpression(p) && p.arguments.includes(cur)) {
      if (['all', 'allSettled', 'race'].includes(nameOf(p.expression))) return;
      if (nameOf(p.expression) === 'pgrestIn') {
        acc.push({ name: 'in', col: literal(p.arguments[1]), value: p.arguments[2]?.getText() ?? '' });
      }
      cur = p;
      continue;
    }
    if (hops >= MAX_HOPS) return;
    let name = null;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.initializer === cur) name = p.name.text;
    else if (ts.isBinaryExpression(p) && p.right === cur && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(p.left)) name = p.left.text;
    if (name) { uses(name, cur, sf, consts, acc, hops, seen, false); return; }
    const fn = ts.isArrowFunction(p) && p.body === cur ? p
      : ts.isReturnStatement(p) ? enclosing(p, isFn) : null;
    if (!fn) return;
    const holder = fn.parent;
    if (ts.isFunctionDeclaration(fn) && fn.name) name = fn.name.text;
    else if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) name = holder.name.text;
    if (name) uses(name, fn, sf, consts, acc, hops, seen, true);
    return;
  }
}

function uses(name, from, sf, consts, acc, hops, seen, called) {
  let scope = scopeOf(from);
  const declares = (s) => {
    let hit = false;
    const v = (n) => {
      if (hit) return;
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && scopeOf(n) === s) hit = true;
      if (ts.isFunctionDeclaration(n) && n.name?.text === name && scopeOf(n) === s) hit = true;
      ts.forEachChild(n, v);
    };
    v(s);
    return hit;
  };
  while (scope && !ts.isSourceFile(scope) && !declares(scope)) scope = scopeOf(scope);
  const visit = (n) => {
    if (ts.isIdentifier(n) && n.text === name && !seen.has(n)) {
      const p = n.parent;
      const isDecl = (ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p) || ts.isParameter(p)) && p.name === n;
      const isProp = ts.isPropertyAccessExpression(p) && p.name === n;
      const isTarget = ts.isBinaryExpression(p) && p.left === n;
      if (!isDecl && !isProp && !isTarget) {
        seen.add(n);
        if (called) {
          if (ts.isCallExpression(p) && p.expression === n) follow(p, sf, consts, acc, hops + 1, seen);
        } else follow(n, sf, consts, acc, hops + 1, seen);
      }
    }
    ts.forEachChild(n, visit);
  };
  if (scope) visit(scope);
}

const inPager = (node) => {
  let n = node.parent;
  while (n) {
    if (ts.isCallExpression(n) && PAGERS.has(nameOf(n.expression))) return true;
    n = n.parent;
  }
  return false;
};

/**
 * Every PostgREST read in one source file, with how much of it can come back.
 * kind: write | count | one | limited | paged | overcap | open
 * `overcap` is a `.limit()` above the 1,000-row reply cap; `open` has no bound.
 */
export function scanReads(text, file = 'x.ts') {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const consts = numericConsts(sf);
  const out = [];
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const m = n.expression.name.text;
      const recv = n.expression.expression.getText();
      const isFrom = m === 'from' && n.arguments.length === 1
        && !/^(Array|Object|Buffer|Uint8Array|Readable)$/.test(recv) && !/\.storage$/.test(recv);
      const isRpc = m === 'rpc' && n.arguments.length >= 1;
      if (isFrom || isRpc) {
        const acc = [];
        follow(n, sf, consts, acc, 0, new Set());
        if (isRpc || acc.some((a) => a.name === 'select' || WRITES.has(a.name))) {
          const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
          const table = literal(n.arguments[0]) ?? `<${n.arguments[0].getText().replace(/\s+/g, ' ').slice(0, 60)}>`;
          out.push({ line, table: isRpc ? `rpc:${table}` : table, kind: kindOf(acc), steps: acc, pager: inPager(n) });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function kindOf(acc) {
  const has = (k) => acc.some((a) => a.name === k);
  if (acc.some((a) => WRITES.has(a.name))) return 'write';
  if (acc.some((a) => a.name === 'select' && a.head)) return 'count';
  if (has('single') || has('maybeSingle')) return 'one';
  if (has('range')) return 'paged';
  const limits = acc.filter((a) => a.name === 'limit');
  if (limits.some((l) => l.n !== null && l.n > ROW_CAP)) return 'overcap';
  if (limits.length) return 'limited';
  return 'open';
}

/**
 * Is this read one of the two shapes that lose rows, and which one?
 * unpaged  : no paging, and nothing says the answer stays under the reply cap
 * unordered: paged, but no order column that is unique, so a page can skip or repeat a row
 */
export function riskOf(read, { smallTables, documentKeys, lookupKeys, orderKeys }) {
  const has = (name, cols) => read.steps.some((s) => s.name === name && cols.includes(s.col));
  if (read.steps.some((s) => s.name === 'in' && (lookupKeys.includes(s.col) || lookupKeys.includes(`${read.table}.${s.col}`)))) return null;
  if (read.kind === 'open' || read.kind === 'overcap') {
    if (read.table.startsWith('rpc:')) return null;
    if (read.kind === 'open' && (Object.hasOwn(smallTables, read.table) || has('eq', documentKeys))) return null;
    return 'unpaged';
  }
  if (read.kind === 'paged') {
    const orders = read.steps.filter((s) => s.name === 'order');
    return orders.some((o) => o.col === null || orderKeys.includes(o.col)) ? null : 'unordered';
  }
  return null;
}

/** Files above their ceiling (`grown`) and below it (`slack`), per risk. */
export function compareCeilings(actual, ceilings) {
  const grown = [];
  const slack = [];
  for (const file of new Set([...Object.keys(actual), ...Object.keys(ceilings)])) {
    for (const risk of ['unpaged', 'unordered']) {
      const now = actual[file]?.[risk] ?? 0;
      const was = ceilings[file]?.[risk] ?? 0;
      if (now > was) grown.push({ file, risk, was, now });
      else if (now < was) slack.push({ file, risk, was, now });
    }
  }
  return { grown, slack };
}

/** The matcher proves itself on known text before its silence is believed. */
export function selfTest(rules) {
  const r = { ...rules, smallTables: { zz_small: 'test' }, documentKeys: ['zz_doc_id'], lookupKeys: ['id', 'zz_heads.doc_no'], orderKeys: ['id'] };
  const cases = [
    ["sb.from('zz_rows').select('a').eq('company_id', 1)", 'unpaged'],
    ["sb.from('zz_rows').select('a').limit(5000)", 'unpaged'],
    ["sb.from('zz_rows').select('a').in('zz_doc_id', ids)", 'unpaged'],
    ["readAll((f, t) => sb.from('zz_rows').select('a').order('created_at').range(f, t))", 'unordered'],
    ["readAll((f, t) => sb.from('zz_rows').select('a').order('created_at').order('id').range(f, t))", null],
    ["let q = sb.from('zz_rows').select('a'); q = q.order('id'); await readAll((f, t) => q.range(f, t))", null],
    ["sb.from('zz_rows').select('a').eq('zz_doc_id', x)", null],
    ["sb.from('zz_rows').select('a').in('id', ids)", null],
    ["sb.from('zz_heads').select('a').in('doc_no', docs)", null],
    ["sb.from('zz_lines').select('a').in('doc_no', docs)", 'unpaged'],
    ["sb.from('zz_rows').select('a').limit(20)", null],
    ["sb.from('zz_rows').select('a').maybeSingle()", null],
    ["sb.from('zz_rows').update({ a: 1 }).eq('b', 2).select('a')", null],
    ["sb.from('zz_small').select('a')", null],
  ];
  return cases.flatMap(([text, want]) => {
    const got = scanReads(text).map((read) => riskOf(read, r));
    return got.length === 1 && got[0] === want ? [] : [`${text} -> ${JSON.stringify(got)}, expected ${want}`];
  });
}
