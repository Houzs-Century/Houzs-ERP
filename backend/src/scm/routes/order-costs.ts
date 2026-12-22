import { Hono } from 'hono';
import type { Env, Variables } from '../env';
import { supabaseAuth } from '../middleware/auth';
import { orderCostMarkHandler, orderCostOrderHandler, orderCostSaveHandler, orderCostsHandler } from './accounting-order-costs';

/** Order costs (owner 2026-12-16 / 2026-12-17; in Procurement since 2026-12-18): Finance, purchasing and the roles
 *  ticked Fill order costs type the real cost of an order line; only Finance marks a line No cost needed; the order
 *  opens beside the page as the Sales report shows it. acc/order-costs.ts. */
export const orderCosts = new Hono<{ Bindings: Env; Variables: Variables }>();
orderCosts.use('*', supabaseAuth);
orderCosts.get('/', orderCostsHandler);
orderCosts.get('/orders/:docNo', orderCostOrderHandler);
orderCosts.put('/:itemId', orderCostSaveHandler);
orderCosts.put('/:itemId/no-cost', orderCostMarkHandler);
