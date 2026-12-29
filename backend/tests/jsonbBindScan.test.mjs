// ---------------------------------------------------------------------------
// jsonbBindScan.node.mjs — the checker's own proof.
//
// A guard that has never been shown to fail is not known to work. Six of the
// ~833 BUG-HISTORY entries were mechanisms that shipped complete and had never
// once fired; two of them were guards. So the scanner behind
// `npm run audit:jsonb-binds` is exercised here against the REAL source of every
// occurrence of the class, in both the shape that caused it and the shape that
// fixed it — the fixtures below are transcribed from the actual files.
//
// node:test and not vitest, for the same reason the checker is a script: the
// backend suite runs in workerd and cannot read the filesystem.
//
//   node --test backend/tests/jsonbBindScan.node.mjs
// ---------------------------------------------------------------------------

import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  scanSource,
  blankComments,
  placeholderIsTextFunnelled,
  stripSqlComments,
} from '../scripts/lib/jsonb-bind-scan.mjs';

const scan = (src) => scanSource('fixture.mjs', src);

// -- the shapes that caused real production damage --------------------------

test('flags a stringified value interpolated into a tagged template (2026-08-13, backfill-2990-delivered-dos.mjs)', () => {
  const found = scan(`
    await pg\`
      INSERT INTO scm.mfg_so_audit_log (so_doc_no, field_changes)
      VALUES (\${docNo}, \${JSON.stringify([{ field: "status", to: "DELIVERED" }])})\`;
  `);
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, 'template');
});

test('flags a stringified param bound to $n::jsonb via .unsafe (2026-08-10, split-collapsed-sofa-lines.mjs)', () => {
  const found = scan(`
    const ins = await tx.unsafe(
      \`INSERT INTO scm.mfg_sales_order_items (variants)
        SELECT COALESCE(i.variants,'{}'::jsonb) || $2::jsonb FROM x i WHERE i.id = $3\`,
      [code, JSON.stringify({ seatHeight: p.seat }), p.row.id]);
  `);
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, 'unsafe');
  assert.match(found[0].snippet, /^\$2 <-/);
});

test('flags the original 2026-08-10 refresh-sofa-colours shape ($1::jsonb, single param)', () => {
  const found = scan(`
    await sql.unsafe('UPDATE scm.x SET variants = $1::jsonb WHERE id = $2', [JSON.stringify(u.patch), id]);
  `);
  assert.equal(found.length, 1);
  assert.match(found[0].snippet, /^\$1 <-/);
});

// -- the shapes that are correct, and must stay silent ----------------------

test('does NOT flag sql.json() / tx.json(), the preferred fix', () => {
  assert.deepEqual(scan("await tx`UPDATE scm.x SET variants = variants || ${tx.json({ seatHeight: 28 })}`;"), []);
  assert.deepEqual(scan("await sql`UPDATE scm.x SET v = ${sql.json(obj)}`;"), []);
});

test('does NOT flag the ::text::jsonb funnel, the allowed .unsafe escape (repair-array-shaped-variants.mjs)', () => {
  const found = scan(`
    const back = await sql.unsafe(
      \`UPDATE \${r.t} SET variants = $2::text::jsonb WHERE id = $1 RETURNING id::text AS id\`,
      [r.id, JSON.stringify(r.obj)]);
  `);
  assert.deepEqual(found, []);
});

test('the ::text funnel is matched per placeholder, not per statement', () => {
  // $1 is funnelled, $2 is not. Only $2 may be reported.
  const found = scan(`
    await sql.unsafe('UPDATE t SET a = $1::text::jsonb, b = $2::jsonb', [JSON.stringify(a), JSON.stringify(b)]);
  `);
  assert.equal(found.length, 1);
  assert.match(found[0].snippet, /^\$2 <-/);
  assert.ok(placeholderIsTextFunnelled('SET a = $1::text::jsonb', 1));
  assert.ok(!placeholderIsTextFunnelled('SET b = $2::jsonb', 2));
});

test('does NOT flag JSON.stringify outside a query — logging, comparison, notes', () => {
  assert.deepEqual(scan(`
    if (JSON.stringify(mine) !== JSON.stringify(v)) note(\`then: \${JSON.stringify(r.obj)}\`);
    console.log(JSON.stringify(payload));
  `), []);
});

// -- the false positive that would have made the checker unusable -----------

test('does NOT flag a prose WARNING about the trap (pg-supabase-transaction.ts)', () => {
  // Transcribed from the real file: correct code, with a comment that describes
  // the wrong code. The first run of this checker flagged it, which is how a
  // guard trains people to ignore it.
  const found = scan(`
    await sql.unsafe(
      'SELECT scm.rebuild_mfg_so_delivery_lines($1::text, $4::jsonb)',
      [
        args.p_doc_no,
        // sql.json(), NOT JSON.stringify(): binding a pre-stringified string
        // to a $n::jsonb parameter double-serializes it.
        sql.json(args.p_rows ?? []),
      ]);
  `);
  assert.deepEqual(found, []);
});

test('a SQL COMMENT mentioning ::text cannot satisfy the funnel check', () => {
  // Found by mutation-testing this checker. split-collapsed-sofa-lines.mjs was
  // fixed to `$2::text::jsonb` and given a comment saying so; reverting only
  // the CODE left the comment, and the funnel test matched the comment and
  // passed the file. The guard stopped guarding the site it was written for.
  const found = scan(`
    await tx.unsafe(
      \`INSERT INTO scm.x (variants)
        -- $2::TEXT::jsonb, and the ::text is load-bearing.
        SELECT COALESCE(i.variants,'{}'::jsonb) || $2::jsonb FROM y i\`,
      [code, JSON.stringify({ seatHeight: 28 }), id]);
  `);
  assert.equal(found.length, 1, 'the comment must not launder the missing ::text cast');
  assert.match(found[0].snippet, /^\$2 <-/);
  assert.equal(stripSqlComments('a -- $2::text::jsonb\nb'), 'a  \nb');
  assert.ok(!placeholderIsTextFunnelled('-- $2::text::jsonb\nSET v = $2::jsonb', 2));
});

test('blankComments preserves byte offsets and line numbers', () => {
  const src = 'a\n// JSON.stringify(x)\nb';
  const out = blankComments(src);
  assert.equal(out.length, src.length);
  assert.equal(out.split('\n').length, src.split('\n').length);
  assert.ok(!out.includes('JSON.stringify'));
});

test('blankComments does not blank a // inside a string or template', () => {
  const src = 'const u = "http://x"; sql`SELECT 1 -- not a js comment`;';
  assert.equal(blankComments(src), src);
});

// -- the scanner must survive the syntax the repo actually writes ------------

test('nested template interpolation does not desynchronise the scan', () => {
  const found = scan(`
    await sql\`INSERT INTO t (\${cols.map((c) => \`"\${c}"\`).join(',')}) VALUES (\${JSON.stringify(v)})\`;
  `);
  assert.equal(found.length, 1, 'the stringify after a nested template must still be seen');
});

test('a params array containing objects and arrays is indexed correctly', () => {
  const found = scan(`
    await sql.unsafe('UPDATE t SET a=$1, b=$2, c=$3::jsonb', [{ x: 1 }, [1, 2], JSON.stringify(c)]);
  `);
  assert.equal(found.length, 1);
  assert.match(found[0].snippet, /^\$3 <-/);
});

// -- the two holes docs/bugs/0814 went through, with CI green ---------------

test('flags the transaction handle `t` — the tag the allowlist did not have (2026-09-11, apply-supplier-bedframe-variants.mjs)', () => {
  /* postgres.js names the transaction handle `t` (`sql.begin(async (t) => …)`),
     and `t` was not in SQL_TAGS, so the scanner never entered the template and
     the bind inside it was never examined. Two production variants blocks became
     ARRAYS before anything noticed. */
  const found = scan(`
    await sql.begin(async (t) => {
      await t\`UPDATE scm.purchase_order_items
                 SET variants = coalesce(variants, '{}'::jsonb) || \${JSON.stringify(set)}::jsonb
               WHERE id = \${id}\`;
    });
  `);
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, 'template');
});

test('flags a NAME assigned from JSON.stringify, not only the call itself (2026-09-11)', () => {
  /* The other half of the same miss: one line of detour past a variable and the
     guard saw nothing. */
  const found = scan(`
    const patch = JSON.stringify(w.set);
    await t\`UPDATE scm.grn_items SET variants = coalesce(variants, '{}'::jsonb) || \${patch}::jsonb WHERE id = \${id}\`;
  `);
  assert.equal(found.length, 1);
  assert.match(found[0].snippet, /patch/);
});

test('the name rule stops at a PARAMETER of the same name, so a true report stays true', () => {
  /* This scanner has no scopes. `const v = JSON.stringify(x)` in one function and
     `async (v) => sql\`… = \${v}\`` in another are different things, and reporting
     the second as the first made 4 of the 9 hits false on the run that added the
     rule. A name used as a parameter is dropped. */
  const found = scan(`
    const v = JSON.stringify(bedVariants(l.desc2));
    const byNumber = async (v) => sql\`SELECT id FROM scm.purchase_orders WHERE po_number = \${v}\`;
  `);
  assert.equal(found.length, 0);
});

test('the text funnel is still the way out, through a variable too', () => {
  const found = scan(`
    const patch = JSON.stringify(set);
    await t\`UPDATE t SET variants = variants || \${patch}::text::jsonb WHERE id = \${id}\`;
  `);
  assert.equal(found.length, 0);
});

// -- shape 3: D1-compat .prepare(sql).bind(...) (B19, Conts #122) ------------

test('flags ?::jsonb bound to JSON.stringify through .prepare().bind() (B19, collection-agent.ts)', () => {
  const src = "await db.prepare(`INSERT INTO t (id, payload) VALUES (?, ?::jsonb)`).bind(id, JSON.stringify(chase)).run();";
  const f = scan(src);
  assert.equal(f.length, 1);
  assert.equal(f[0].kind, 'bind');
  assert.match(f[0].snippet, /^\?2 <- JSON\.stringify/);
});

test('?::text::jsonb with .bind() is the fix, not a finding', () => {
  const src = "await db.prepare(`INSERT INTO t (id, payload) VALUES (?, ?::text::jsonb)`).bind(id, JSON.stringify(chase)).run();";
  assert.deepEqual(scan(src), []);
});

test('a plain ? bound to a string is left alone unless the file is strict (TEXT columns take strings)', () => {
  const src = "await db.prepare('INSERT INTO audit (id, meta) VALUES (?, ?)').bind(id, JSON.stringify(meta)).run();";
  assert.deepEqual(scan(src), []);
  const strict = scanSource('backend/src/services/agents/x.ts', src, { strictBind: true });
  assert.equal(strict.length, 1);
  assert.equal(strict[0].kind, 'bind');
});

test('a ? inside a SQL string literal does not shift the placeholder count', () => {
  const src = "await db.prepare(\"UPDATE t SET note = 'why?', payload = ?::jsonb WHERE id = ?\").bind(JSON.stringify(p), id).run();";
  const f = scan(src);
  assert.equal(f.length, 1);
  assert.match(f[0].snippet, /^\?1 </);
});

test('a single-quoted JS SQL string still exposes its placeholders (pms-agent.ts brief insert)', () => {
  const bad = "await db.prepare('INSERT INTO b (id, brief) VALUES (?, ?::jsonb)').bind(id, JSON.stringify(brief)).run();";
  assert.equal(scan(bad).length, 1);
  const good = "await db.prepare('INSERT INTO b (id, brief) VALUES (?, ?::text::jsonb)').bind(id, JSON.stringify(brief)).run();";
  assert.deepEqual(scanSource('backend/src/services/agents/x.ts', good, { strictBind: true }), []);
});

// -- .unsafe(CONST, [...]): the statement is a constant in the same file -------

test('reads the funnel off a SQL constant declared in the file (delivery-board-sql.ts shape)', () => {
  const funnelled = "const Q = `SELECT * FROM t WHERE id IN (SELECT jsonb_array_elements_text($1::text::jsonb))`;\n"
    + 'await sql.unsafe(Q, [JSON.stringify(ids)]);';
  assert.deepEqual(scan(funnelled), []);
  const bare = "const Q = `SELECT * FROM t WHERE id IN (SELECT jsonb_array_elements_text($1::jsonb))`;\n"
    + 'await sql.unsafe(Q, [JSON.stringify(ids)]);';
  assert.equal(scan(bare).length, 1);
  // An identifier the file does not declare still flags: no text, no funnel.
  assert.equal(scan('await sql.unsafe(IMPORTED_Q, [JSON.stringify(ids)]);').length, 1);
});

test('flags a stringified param bound through packedRows(sql, text, params), type argument or not', () => {
  const src = (cast, type) => `
    const Q = \`SELECT jsonb_array_elements($2${cast})\`;
    const docsJson = JSON.stringify(docs);
    const rows = await packedRows${type}(sql, Q, [id, docsJson], isPackingOn(c.env));
  `;
  for (const type of ['', '<Row>', '<Omit<Row, Keys> & Record<Keys, unknown[][]>>', '<{ a: B[]; so: Array<string | null> }>']) {
    const found = scan(src('::jsonb', type));
    assert.equal(found.length, 1, type);
    assert.match(found[0].snippet, /^\$2 <-/);
    assert.deepEqual(scan(src('::text::jsonb', type)), []);
  }
});

test('flags a stringified param bound through .unsafe<T>(text, params)', () => {
  const src = (cast) => `await sql.unsafe<{ id: string }[]>('UPDATE t SET v = $1${cast}', [JSON.stringify(v)]);`;
  assert.equal(scan(src('::jsonb')).length, 1);
  assert.deepEqual(scan(src('::text::jsonb')), []);
});

test('flags a param stringified by a one-line helper of the same file (delivery-board-sql.ts jsonOrNull)', () => {
  const src = (cast) => `
    const jsonOrNull = (v: unknown): string | null => (v == null ? null : JSON.stringify(v));
    const rows = await packedRows<Row>(sql, 'SELECT $1${cast}', [jsonOrNull(ids ?? null)], true);
  `;
  assert.equal(scan(src('::jsonb')).length, 1);
  assert.deepEqual(scan(src('::text::jsonb')), []);
  assert.deepEqual(scan(`
    const shown = (v) => (v === null ? 'null' : JSON.stringify(v));
    await sql\`INSERT INTO log (note) VALUES (\${\`was \${shown(old)}\`})\`;
  `), [], 'a helper quoted inside a text note is not a json bind');
});

test('a stringified name in the middle of the params array is not mistaken for a function parameter', () => {
  const found = scan(`
    const pairsJson = JSON.stringify(pairs);
    await packedRows(sql, 'SELECT $1, $2::jsonb, $3', [a, pairsJson, b], true);
  `);
  assert.equal(found.length, 1);
  assert.match(found[0].snippet, /^\$2 <- pairsJson/);
});
