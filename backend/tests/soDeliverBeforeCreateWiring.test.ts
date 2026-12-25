import { describe, expect, test } from 'vitest';
import { soRouterSource } from './lib/so-router-source';

const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const code = stripComments(soRouterSource());

describe('Deliver Before is written on SO create and read back with the order', () => {
  test('the create insert stores body.customerDeliverByDate as a date', () => {
    expect(code).toContain('customer_deliver_by_date: dateOrNull(body.customerDeliverByDate),');
  });

  test('the header PATCH maps customerDeliverByDate onto its own column', () => {
    expect(code).toContain("['customerDeliverByDate', 'customer_deliver_by_date']");
  });

  test('the list and detail header columns include it', () => {
    expect(code).toMatch(/customer_delivery_date, customer_deliver_by_date, processing_date/);
  });

  test('it is not sent as the trip-driven Delivery Date', () => {
    expect(code).not.toMatch(/customer_delivery_date:\s*dateOrNull\(body\.customerDeliverByDate\)/);
  });
});
