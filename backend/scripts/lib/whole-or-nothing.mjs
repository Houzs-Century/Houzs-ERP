import { DOC_NO_COUNTER_RPC } from '../../src/scm/lib/doc-no.ts';
import { pgrestShim } from './pgrest-shim.mjs';

const FUNCTION_ON_FILE = `SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'scm' AND p.proname = $1 LIMIT 1`;

/**
 * Runs one item of a correction, however many statements the app's functions make
 * of it, as ONE transaction on `sql` (postgres.js). `work(sb, tx)` gets the client
 * the app's functions take and the transaction itself, to read back what they
 * wrote. It is kept only when the work answers with `done`, every statement in it
 * succeeded and the shim met no method it does not know; any other answer is given
 * back with nothing written, and a throw or a failed statement, also one the app
 * only logged, is thrown with nothing written.
 *
 * Document numbers are claimed outside the transaction, as the app claims them:
 * inside, the counter's row would stay locked for the length of the item and hold
 * up everyone who creates a paper of that series. A number claimed for an item
 * that is taken back is not used.
 *
 * A function this database does not have is answered as missing without calling
 * it: the app then takes its other way, which a failed call inside a transaction
 * would no longer allow.
 */
export function wholeOrNothing(sql) {
  const outside = pgrestShim(sql, 'scm');
  const known = new Map();
  const onFile = (name) => {
    if (!known.has(name)) known.set(name, sql.unsafe(FUNCTION_ON_FILE, [name]).then((rows) => rows.length > 0));
    return known.get(name);
  };

  return async (work) => {
    const failures = [];
    let answer = null;
    try {
      return await sql.begin(async (tx) => {
        const unsafe = (text, params) => {
          const q = tx.unsafe(text, params);
          q.catch((e) => failures.push(String(e?.message ?? e)));
          return q;
        };
        const sb = pgrestShim({ unsafe }, 'scm');
        const inside = sb.rpc;
        sb.rpc = async (name, args) => {
          if (name === DOC_NO_COUNTER_RPC) return outside.rpc(name, args);
          if (await onFile(name)) return inside(name, args);
          return { data: null, error: { code: '42883', message: `function scm.${name} does not exist` } };
        };
        const out = await work(sb, tx);
        if (sb.__gaps.length > 0) throw new Error(`the shim met a method it does not implement: ${sb.__gaps.join(' | ')}`);
        if (!out.done && failures.length === 0) answer = out;
        if (!out.done) throw new Error(out.refused ?? out.left ?? 'not done');
        return out;
      });
    } catch (e) {
      if (answer) return answer;
      const message = String(e?.message ?? e);
      const [first] = failures;
      throw new Error(first == null || message.includes(first) ? message : `${message} (first failed statement: ${first})`, { cause: e });
    }
  };
}
