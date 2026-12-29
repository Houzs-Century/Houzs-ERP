// ---------------------------------------------------------------------------
// jsonb-bind-scan.mjs — the pure scanner behind `npm run audit:jsonb-binds`.
//
// Separated from the CLI so its logic can be unit-tested against fixture source
// strings (tests/jsonbBindScan.node.mjs) without touching the filesystem. The
// checker that guards a class must itself be proven, or it joins the class.
//
// THE RULE IT ENFORCES, and why it is total.
//
// postgres.js asks the SERVER for parameter types before it binds
// (connection.js:238 sets `describeFirst` whenever there are parameters and the
// statement is not prepared — which is every query in this repo, because every
// client is opened with `prepare: false`). When the server answers "that
// parameter is jsonb" (OID 3802), the driver runs its own JSON.stringify over
// the value (types.js:17-19, installed under every OID in `from`). A value that
// was ALREADY a string therefore gets encoded a second time and lands as a
// jsonb STRING rather than the object or array that was meant.
//
// A jsonb string is valid jsonb. Nothing errors. `variants->>'fabricId'`
// returns NULL, `jsonb_typeof` says "string", every Array.isArray() reader sees
// nothing, and the UPDATE still reports a rowcount — which is what let three
// production apply runs report "APPLIED - stamped 146 sofa lines" on 2026-08-10
// while they destroyed the column. See docs/jsonb-double-encoding-coe.md.
//
// So: a pre-serialized string may never be bound as a query parameter, in
// either of the two shapes this repo writes.
//
//   TAGGED TEMPLATE   sql`... ${JSON.stringify(x)} ...`     FLAGGED
//                     sql`... ${sql.json(x)} ...`           correct
//
//   .unsafe(text,[]) `... $2::jsonb ...`, [JSON.stringify(x)]      FLAGGED
//                    `... $2::text::jsonb ...`, [JSON.stringify(x)] allowed
//                    packedRows(sql, text, []) is read the same way
//
// The `::text::jsonb` funnel is the one legal escape: `::text` makes the SERVER
// type that parameter as text, so the driver's json serializer never runs and
// the single explicit cast does the decoding exactly once.
//
// WHY THE RULE IS NOT "grep for ::jsonb". The 2026-08-13 sweep for this class
// keyed on the cast and missed `backfill-2990-delivered-dos.mjs`, which binds a
// stringified array straight into `scm.mfg_so_audit_log.field_changes` (jsonb
// NOT NULL) with NO cast anywhere — the column type alone is enough to trigger
// the driver. The parameter, not the cast, is the thing to look at.
// ---------------------------------------------------------------------------

/** Tags whose template literals are SQL in this repo. `sql`/`tx`/`pg` are the
 *  postgres.js handle names actually used; the rest are the aliases that appear
 *  in scripts. A new alias only needs adding here. */
/* `t` is postgres.js's own name for the transaction handle — `sql.begin(async
   (t) => …)` — and its absence here is the FIRST of the two reasons
   docs/bugs/0814 walked past this guard with CI green: the scanner never
   entered the template at all, so the bind inside it was never examined. A
   one-letter tag is only ever matched as `t`+backtick, which is a tagged
   template and not an identifier in ordinary code. */
const SQL_TAGS = ['sql', 'tx', 't', 'pg', 'client', 'conn', 'db', 'trx', 'dst', 'src'];

const STRINGIFY = 'JSON.stringify(';

/** Walk from `open` (index of an opening bracket) to its match, skipping over
 *  string and template literals so a bracket inside a string cannot confuse
 *  the count. Returns the index of the closing bracket, or -1. */
export function matchBracket(text, open) {
  const CLOSE = { '(': ')', '[': ']', '{': '}' };
  const want = CLOSE[text[open]];
  if (!want) return -1;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      for (; i < text.length; i++) {
        if (text[i] === '\\') { i++; continue; }
        // A `${` inside a template literal can itself contain any bracket or
        // quote, so recurse through it rather than scanning naively.
        if (quote === '`' && text[i] === '$' && text[i + 1] === '{') {
          const end = matchBracket(text, i + 1);
          if (end === -1) return -1;
          i = end;
          continue;
        }
        if (text[i] === quote) break;
      }
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Split the top-level comma-separated elements of an argument/array span,
 *  returning `{ start, end, text }` per element. Brackets, strings and template
 *  literals are skipped, so `f(a, [b, c], "d,e")` yields three elements. */
export function splitTopLevel(text, open, close) {
  const parts = [];
  let start = open + 1;
  for (let i = open + 1; i < close; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      for (; i < close; i++) {
        if (text[i] === '\\') { i++; continue; }
        if (quote === '`' && text[i] === '$' && text[i + 1] === '{') {
          const end = matchBracket(text, i + 1);
          if (end === -1) break;
          i = end;
          continue;
        }
        if (text[i] === quote) break;
      }
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      const end = matchBracket(text, i);
      if (end === -1) break;
      i = end;
      continue;
    }
    if (ch === ',') {
      parts.push({ start, end: i, text: text.slice(start, i) });
      start = i + 1;
    }
  }
  parts.push({ start, end: close, text: text.slice(start, close) });
  return parts;
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/**
 * Blank out `//` and block comments, preserving every byte position and every
 * newline so reported line numbers still point at the real source.
 *
 * This matters more than it looks. The first run of this checker flagged
 * `backend/src/scm/lib/pg-supabase-transaction.ts` — the file the COE names as
 * having been given "careful comments" instead of a fix. Its code is correct
 * (`sql.json(...)`); what matched was the comment WARNING about the trap. A
 * checker that cannot tell a warning from a violation trains people to ignore
 * it, which is the failure mode this whole exercise is about.
 */
export function blankComments(text) {
  const out = text.split('');
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (quote === '`' && text[i] === '$' && text[i + 1] === '{') {
          // Interpolations can hold comments; let the outer loop handle them
          // by simply continuing past the `${`.
          i += 2;
          continue;
        }
        if (text[i] === quote) { i++; break; }
        i++;
      }
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') { out[i] = ' '; i++; }
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      for (; i < stop; i++) if (text[i] !== '\n') out[i] = ' ';
      continue;
    }
    i++;
  }
  return out.join('');
}

/**
 * Strip SQL comments (`-- to end of line`, `/* ... *\/`) from a query string.
 *
 * Required, and found by mutation-testing this very checker. The fix applied to
 * split-collapsed-sofa-lines.mjs carries a SQL comment explaining why the cast
 * reads `$2::text::jsonb`. Reverting the CODE to `$2::jsonb` left that comment
 * in place — and the funnel test below, run over the raw query text, matched
 * the comment and passed the file. The guard would have silently stopped
 * guarding the exact site it was written for, which is the failure this whole
 * change is about. A comment must never be able to satisfy a check.
 */
export function stripSqlComments(sqlText) {
  return sqlText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
}

/** Does the SQL text funnel placeholder `$n` through ::text before any json
 *  cast? That is the one safe way to bind an already-serialized string. */
export function placeholderIsTextFunnelled(sqlText, n) {
  // `$2::text::jsonb`, `$2 :: text`, `$2::TEXT::json` — whitespace and case are
  // both legal in Postgres, and a following `::jsonb` is expected, not required
  // (the column may already be jsonb).
  const re = new RegExp(`\\$${n}\\s*::\\s*text\\b`, 'i');
  return re.test(stripSqlComments(sqlText));
}

/** The text that follows the n-th (1-based) `?` placeholder of a D1-style
 *  statement, or null when there are fewer. `?` inside a SQL string literal is
 *  skipped. */
export function textAfterQuestionMark(sqlText, n) {
  const s = stripSqlComments(sqlText);
  let seen = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "'") { const end = s.indexOf("'", i + 1); if (end === -1) return null; i = end; continue; }
    if (s[i] === '?') { seen++; if (seen === n) return s.slice(i + 1, i + 40); }
  }
  return null;
}

/**
 * Scan one source file's text for pre-serialized values bound as parameters.
 * Pure: takes text, returns findings. `file` is only used for reporting.
 *
 * `strictBind`: a D1-compat `.prepare(sql).bind(...)` argument that is a
 * stringified value must go through `?::text::jsonb` whatever its column.
 * Off by default because a TEXT column (audit meta, roles.permissions) rightly
 * takes the string, and the scanner cannot see column types; on for code whose
 * every such column is jsonb (the AI agents). With it off, only a placeholder
 * that names its own json cast (`?::jsonb`) is a finding.
 *
 * @returns {Array<{file:string, line:number, kind:'template'|'unsafe'|'bind', snippet:string}>}
 */
/** A bare identifier naming a `const X = \`...\`` (or '...' / "...") in the same
 *  file resolves to that literal's text; anything else is returned unchanged. */
export function resolveSqlConst(fileText, expr) {
  const name = expr.trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return expr;
  const m = new RegExp(String.raw`(?:const|let|var)\s+` + name + String.raw`\s*=\s*([\x60'"])`).exec(fileText);
  if (!m) return expr;
  const start = m.index + m[0].length;
  const end = fileText.indexOf(m[1], start);
  return end === -1 ? expr : fileText.slice(start, end);
}

export function scanSource(file, rawText, opts = { strictBind: false }) {
  const findings = [];
  // Comments are blanked position-for-position: a prose WARNING about this trap
  // must not read as an instance of it, and line numbers must stay true.
  const text = blankComments(rawText);

  /* A NAME can carry the damage just as well as the call. On 2026-09-11
     `apply-supplier-bedframe-variants.mjs` shipped this, CI green:

         const patch = JSON.stringify(w.set);
         await t`… variants = coalesce(variants, '{}'::jsonb) || ${patch}::jsonb …`

     and it turned two production variants blocks into ARRAYS (docs/bugs/0814).
     The scanner only looked for `JSON.stringify(` INSIDE the interpolation, so a
     one-line detour past a variable walked straight through the guard it was
     written to be. Any identifier assigned from JSON.stringify in this file is
     now the same finding as the call itself — the repo's own rule that a checker
     which cannot match must never read as a pass. */
  const stringified = new Set();
  const assignRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*JSON\.stringify\s*\(/g;
  let a;
  while ((a = assignRe.exec(text)) !== null) stringified.add(a[1]);
  /* A NAME is only evidence while it means one thing in the file. This scanner
     has no scopes, so a short name that is ALSO a parameter somewhere —
     `const v = JSON.stringify(x)` in one function and `async (v) => sql\`… = ${v}\``
     in another — would report the second as the first. Measured when this rule
     was added: 4 of 9 hits were exactly that. A name used as a parameter is
     therefore dropped, which trades a little reach for a report that is true;
     the direct `JSON.stringify(...)` match below is unaffected. */
  for (const name of [...stringified]) {
    const asParam = new RegExp(`\\([^()]*\\b${name}\\b[^()]*\\)\\s*(?::[^=;{}]*)?(?:=>|\\{)|\\b${name}\\s*=>`);
    if (asParam.test(text)) stringified.delete(name);
  }
  const helperRe = /const\s+([A-Za-z_$][\w$]*)\s*=\s*\([^()\n]*\)[^=\n]*=>[^\n;{]*JSON\.stringify\(/g;
  const helpers = [...text.matchAll(helperRe)].map((h) => h[1]);
  /** The expression is a pre-serialized string: the call, a one-line helper that
   *  makes it (`jsonOrNull(x)`), or a name that was assigned from it. `patch`,
   *  `patch ?? '{}'` and `${patch}` all count. */
  const isStringified = (expr) => {
    if (expr.includes(STRINGIFY)) return true;
    if (helpers.some((h) => expr.trim().startsWith(`${h}(`))) return true;
    for (const name of stringified) {
      if (new RegExp(`(^|[^\w$.])${name}([^\w$]|$)`).test(expr)) return true;
    }
    return false;
  };

  // ---- shape 1: a stringified value interpolated into a SQL tagged template.
  const tagRe = new RegExp(`(^|[^\\w$.])(${SQL_TAGS.join('|')})\\s*\`` , 'g');
  let m;
  while ((m = tagRe.exec(text)) !== null) {
    const backtick = m.index + m[0].length - 1;
    // Walk the template body, visiting each ${...} interpolation.
    for (let i = backtick + 1; i < text.length; i++) {
      if (text[i] === '\\') { i++; continue; }
      if (text[i] === '`') break;               // end of this template
      if (text[i] === '$' && text[i + 1] === '{') {
        const end = matchBracket(text, i + 1);
        if (end === -1) break;
        const expr = text.slice(i + 2, end);
        if (isStringified(expr)) {
          // `${JSON.stringify(x)}::text::jsonb` is the explicit funnel and is
          // allowed, same as the .unsafe form below.
          const after = text.slice(end + 1, end + 24);
          if (!/^\s*::\s*text\b/i.test(after)) {
            findings.push({
              file,
              line: lineOf(text, i),
              kind: 'template',
              snippet: expr.trim().slice(0, 90),
            });
          }
        }
        i = end;
        continue;
      }
    }
    tagRe.lastIndex = backtick + 1;
  }

  // ---- shape 2: .unsafe(sqlText, [ ...params ]) with a stringified param, or
  // packedRows<T>(sql, sqlText, [ ...params ], packed), which ends in one.
  const unsafeRe = /(?:\.unsafe|\b(packedRows)\s*(?:<[^()]*>)?)\s*\(/g;
  while ((m = unsafeRe.exec(text)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = matchBracket(text, open);
    if (close === -1) continue;
    const args = splitTopLevel(text, open, close).slice(m[1] ? 1 : 0);
    if (args.length < 2) { unsafeRe.lastIndex = open + 1; continue; }
    /* `.unsafe(BOARD_SQL, [...])`: the statement is a constant declared in this file.
       Read the funnel off its text; without this every such call was a finding
       whatever its SQL said, and the only "fix" left was hiding the stringify. */
    const sqlText = resolveSqlConst(text, args[0].text);
    // The params argument is an array literal; if it is a variable we cannot
    // index it, so fall back to flagging any stringify inside it.
    const paramsSpan = args[1];
    const arrOpen = paramsSpan.text.indexOf('[');
    if (arrOpen !== -1) {
      const absOpen = paramsSpan.start + arrOpen;
      const absClose = matchBracket(text, absOpen);
      if (absClose !== -1) {
        const params = splitTopLevel(text, absOpen, absClose);
        params.forEach((p, idx) => {
          if (!isStringified(p.text)) return;
          if (placeholderIsTextFunnelled(sqlText, idx + 1)) return;
          findings.push({
            file,
            line: lineOf(text, p.start),
            kind: 'unsafe',
            snippet: `$${idx + 1} <- ${p.text.trim().slice(0, 80)}`,
          });
        });
      }
    } else if (isStringified(paramsSpan.text)) {
      findings.push({
        file,
        line: lineOf(text, paramsSpan.start),
        kind: 'unsafe',
        snippet: paramsSpan.text.trim().slice(0, 90),
      });
    }
    unsafeRe.lastIndex = open + 1;
  }

  // ---- shape 3: D1-compat .prepare(sqlText).bind(...params). d1-compat runs
  // it as postgres.js .unsafe(text, params), so the same driver rule applies:
  // `?::jsonb` with JSON.stringify(x) is stored as a jsonb STRING.
  const prepareRe = /\.prepare\s*\(/g;
  while ((m = prepareRe.exec(text)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = matchBracket(text, open);
    if (close === -1) continue;
    const bindM = /^\s*\.bind\s*\(/.exec(text.slice(close + 1));
    prepareRe.lastIndex = open + 1;
    if (!bindM) continue;
    // Drop the JS string delimiters: a single-quoted JS string would otherwise
    // read as one SQL string literal and hide every placeholder in it.
    const sqlText = splitTopLevel(text, open, close)[0].text.trim().replace(/^(['"`])([\s\S]*)\1$/, '$2');
    const bOpen = close + bindM[0].length;
    const bClose = matchBracket(text, bOpen);
    if (bClose === -1) continue;
    splitTopLevel(text, bOpen, bClose).forEach((p, idx) => {
      if (!isStringified(p.text)) return;
      const after = textAfterQuestionMark(sqlText, idx + 1) ?? '';
      if (/^\s*::\s*text\b/i.test(after)) return;
      if (!opts.strictBind && !/^\s*::\s*jsonb?\b/i.test(after)) return;
      findings.push({ file, line: lineOf(text, p.start), kind: 'bind', snippet: `?${idx + 1} <- ${p.text.trim().slice(0, 80)}` });
    });
  }

  return findings.sort((a, b) => a.line - b.line);
}
