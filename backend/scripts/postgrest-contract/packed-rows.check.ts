import { createServer } from 'node:http';
import { getSupabaseService } from '../../src/db/supabase';
import type { Env } from '../../src/types';

const REST = process.env.POSTGREST_URL ?? 'http://127.0.0.1:3000';
const asked: string[] = [];
const answered: string[] = [];
let damage = false;

const proxy = createServer((req, res) => {
  void (async () => {
    const headers = new Headers();
    for (const name of ['accept', 'accept-profile', 'content-profile', 'prefer', 'range', 'range-unit', 'content-type']) {
      const value = req.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    asked.push(headers.get('accept') ?? '');
    const answer = await fetch(`${REST}${(req.url ?? '').replace('/rest/v1', '')}`, { method: req.method, headers });
    const type = answer.headers.get('content-type') ?? '';
    answered.push(type);
    const body = Buffer.from(await answer.arrayBuffer());
    const cut = damage && type.includes('vnd.houzs.packed');
    const range = answer.headers.get('content-range');
    res.writeHead(answer.status, { 'content-type': type, ...(range ? { 'content-range': range } : {}) });
    res.end(cut ? body.subarray(0, body.length - 3) : body);
  })();
});
let port = 0;

const client = (REST_PACKED: string) =>
  getSupabaseService({ SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: 'contract', REST_PACKED } as Env);
type Client = ReturnType<typeof client>;
const VIEW = 'mfg_sales_orders_with_payment_totals';

const READS: Record<string, { packed: boolean; read: (sb: Client) => PromiseLike<unknown> }> = {
  'every row of a view': { packed: true, read: (sb) => sb.from(VIEW).select('*').order('doc_no') },
  'a filter and an order': { packed: true, read: (sb) => sb.from(VIEW).select('doc_no, status').eq('company_id', 1).order('doc_no', { ascending: false }) },
  'a page with an exact count': { packed: true, read: (sb) => sb.from(VIEW).select('doc_no', { count: 'exact' }).order('doc_no').range(1, 2) },
  'a grouped count': { packed: true, read: (sb) => sb.from('mfg_sales_orders').select('status, n:doc_no.count()').order('status') },
  'no rows': { packed: true, read: (sb) => sb.from(VIEW).select('*').eq('doc_no', 'none') },
  'a thousand rows': { packed: true, read: (sb) => sb.from('packed_sample').select('*').order('id') },
  'a joined child list': { packed: true, read: (sb) => sb.from('packed_parent').select('id, packed_child(id, name)').order('id') },
  'at most one row': { packed: true, read: (sb) => sb.from(VIEW).select('*').order('doc_no').limit(1).maybeSingle() },
  'exactly one row': { packed: false, read: (sb) => sb.from(VIEW).select('*').order('doc_no').limit(1).single() },
  'a count without rows': { packed: false, read: (sb) => sb.from(VIEW).select('*', { count: 'exact', head: true }) },
  'a column that does not exist': { packed: false, read: (sb) => sb.from(VIEW).select('nope') },
};

const failures: string[] = [];
const expectThat = (label: string, ok: boolean) => {
  if (!ok) failures.push(label);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
};

async function main(): Promise<void> {
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  const address = proxy.address();
  port = typeof address === 'object' && address ? address.port : 0;

  for (const [label, { packed, read }] of Object.entries(READS)) {
    const plain = JSON.stringify(await read(client('off')));
    answered.length = 0;
    const viaPacked = JSON.stringify(await read(client('on')));
    expectThat(`${label}: same answer`, viaPacked === plain);
    expectThat(`${label}: ${packed ? 'came packed' : 'was not packed'}`, answered.some((t) => t.includes('vnd.houzs.packed')) === packed);
  }

  damage = true;
  asked.length = 0;
  const repaired = JSON.stringify(await READS['a thousand rows']!.read(client('on')));
  damage = false;
  expectThat('a damaged answer is read again, plain', repaired === JSON.stringify(await READS['a thousand rows']!.read(client('off'))));
  expectThat('the damaged read asked once packed and once plain', asked[0]!.includes('vnd.houzs.packed') && !asked[1]!.includes('vnd.houzs.packed'));

  proxy.close();
  if (failures.length) {
    console.error(`${failures.length} failed`);
    process.exit(1);
  }
}

void main();
