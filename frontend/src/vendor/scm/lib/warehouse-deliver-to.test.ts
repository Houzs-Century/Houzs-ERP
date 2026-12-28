import { describe, expect, it } from 'vitest';
import { warehouseDeliverTo, warehouseFullAddress } from './warehouse-deliver-to';

describe('warehouse DELIVER TO address (2990-0090)', () => {
  it('prints street, postcode, city and state', () => {
    expect(warehouseDeliverTo({
      code: 'KL WAREHOUSE', location: '1831-B, Jalan KPB 1, Taman Bukit Belimbing',
      postcode: '43300', city: 'Seri Kembangan', state: 'Selangor', country: 'Malaysia',
    })).toEqual({
      purchase_location_name: 'KL WAREHOUSE',
      delivery_address: '1831-B, Jalan KPB 1, Taman Bukit Belimbing, 43300 Seri Kembangan, Selangor',
    });
  });

  it('does not repeat a postcode, city or state already written', () => {
    expect(warehouseFullAddress({
      location: '51, Jalan Utara PJS 52, 46200 Petaling Jaya', postcode: '46200', city: 'Petaling Jaya', state: 'Selangor',
    })).toBe('51, Jalan Utara PJS 52, 46200 Petaling Jaya, Selangor');
    expect(warehouseFullAddress({ location: 'Jalan Kerinchi', postcode: '59200', city: 'Kuala Lumpur', state: 'Kuala Lumpur' }))
      .toBe('Jalan Kerinchi, 59200 Kuala Lumpur');
  });

  it('keeps the city and state when only a road is named after them', () => {
    expect(warehouseFullAddress({ location: '12, Jalan Puchong, Taman Maju', postcode: '47100', city: 'Puchong', state: 'Selangor' }))
      .toBe('12, Jalan Puchong, Taman Maju, 47100 Puchong, Selangor');
    expect(warehouseFullAddress({ location: '8 Jalan Selangor', postcode: '46000', city: 'Petaling Jaya', state: 'Selangor' }))
      .toBe('8 Jalan Selangor, 46000 Petaling Jaya, Selangor');
    expect(warehouseFullAddress({ location: '12 Jalan A\n43300 Seri Kembangan Selangor', postcode: '43300', city: 'Seri Kembangan', state: 'Selangor' }))
      .toBe('12 Jalan A\n43300 Seri Kembangan Selangor');
  });

  it('names a foreign country, and is null with nothing on file', () => {
    expect(warehouseFullAddress({ location: '', state: 'Guangdong', country: 'China' })).toBe('Guangdong, China');
    expect(warehouseFullAddress({ location: null, country: 'Malaysia' })).toBeNull();
    expect(warehouseDeliverTo(undefined)).toEqual({ purchase_location_name: null, delivery_address: null });
  });
});
