import { expect, test } from 'vitest';
import { DO_JOBS } from '../../services/threepl/deliveries';
import { FEED_SINCE_SQL, emTransporterUpdateSql } from '../../lib/delivery-sheet-feed';
import { fakeSb } from './fake-postgrest';
import { BOARD_DATA_SQL, BOARD_HEAD_SQL } from './delivery-board-sql';
import { isPostageDo, lorryDoSql, lorryDosOnly, postageRefusal } from './delivery-type';

const dos = [{ id: 'L', delivery_type: 'LORRY' }, { id: 'P', delivery_type: 'POSTAGE' }, { id: 'N', delivery_type: null }];

test('a DO with an empty delivery type is a lorry DO', async () => {
  expect(dos.filter(isPostageDo).map((d) => d.id)).toEqual(['P']);
  const { data } = await lorryDosOnly(fakeSb({ delivery_orders: dos }).from('delivery_orders').select('id'));
  expect((data as Array<{ id: string }>).map((d) => d.id)).toEqual(['L', 'N']);
  expect(lorryDoSql('d')).toBe("d.delivery_type IS DISTINCT FROM 'POSTAGE'");
});

test('the refusal names the DOs and says why', () => {
  expect(postageRefusal(['DO-1'], 'be put on a trip').message).toBe('DO-1 goes by courier, so it cannot be put on a trip.');
  expect(postageRefusal(['DO-1', 'DO-2', null], 'have a 3PL fee').message).toBe('DO-1, DO-2 go by courier, so they cannot have a 3PL fee.');
  expect(postageRefusal([null], 'be put on a trip')).toMatchObject({ error: 'postage_do', message: 'This delivery order goes by courier, so it cannot be put on a trip.' });
});

test('the hand-written lorry SQL leaves postage DOs out, and never with a filter that drops an empty type', () => {
  for (const [sql, aliases] of [[DO_JOBS, ['d', 'o']], [BOARD_HEAD_SQL, ['o', 'd']], [BOARD_DATA_SQL, ['dos', 't', 'd']], [FEED_SINCE_SQL, ['d2']], [emTransporterUpdateSql(1), ['dd']]] as const) {
    for (const a of aliases) expect(sql).toContain(lorryDoSql(a));
    expect(sql).not.toMatch(/delivery_type\s*(<>|!=|= 'LORRY')/);
  }
});
