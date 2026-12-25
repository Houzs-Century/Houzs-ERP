import { describe, expect, test } from 'vitest';
import { siCancelPrompt } from './sales-invoice-cancel';

describe('siCancelPrompt', () => {
  test('names the invoice and says the system does not bill the goods again', () => {
    const p = siCancelPrompt('HC-SI-2612-001');
    expect(p.title).toBe('Cancel invoice HC-SI-2612-001?');
    expect(p.body).toContain('The system does not invoice the delivered goods again by itself');
    expect(p.body).toContain('reopen this invoice or use Transfer to Sales Invoice on the delivery order');
    expect(p.confirmLabel).toBe('Cancel invoice');
  });
  test('asks without a number when the invoice has none', () => {
    expect(siCancelPrompt(null).title).toBe('Cancel this invoice?');
    expect(siCancelPrompt('').title).toBe('Cancel this invoice?');
  });
});
