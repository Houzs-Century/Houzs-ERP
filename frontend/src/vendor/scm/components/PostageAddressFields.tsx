import { SoAddressLines } from '../../../components/SoAddressLines';
import { cityPlaceholder, pickCity, pickPostcode, pickState, postcodePlaceholder, useAddressCascade } from '../lib/address-cascade';
import { countryForState, useLocalities } from '../lib/localities-queries';
import type { ConvertAddress } from '../lib/postage-convert';
import { AddressPostcodeField } from './AddressPostcodeField';
import { SearchableSelect } from './SearchableSelect';
import { StatePicker } from './StatePicker';

const withCurrent = (options: string[], current: string): string[] => (current && !options.includes(current) ? [current, ...options] : options);

/** The address of one SO in Convert to postage, desktop and phone: a grid of two columns around it. State, City and Postcode fill each other in as on the SO form. */
export function PostageAddressFields({ at, disabled, onChange, classes }: {
  at: ConvertAddress; disabled: boolean; onChange: (to: Partial<ConvertAddress>) => void; classes: { field: string; label: string; input: string };
}) {
  const loc = useLocalities();
  const rows = loc.data ?? [];
  const { cities, postcodes } = useAddressCascade(rows, at.state, at.city);
  const off = disabled || loc.isLoading;
  return (
    <>
      <SoAddressLines lines={[at.address1, at.address2, '', '']} town={at} disabled={disabled} style={{ gridColumn: '1 / -1' }} fieldClassName={classes.field} labelClassName={classes.label} inputClassName={() => classes.input}
        onChange={(line, v) => (line <= 2 ? onChange(line === 1 ? { address1: v } : { address2: v }) : undefined)} />
      <label className={classes.field} style={{ gridColumn: '1 / -1' }}><span className={classes.label}>State</span>
        <StatePicker value={at.state} disabled={off} placeholder="Pick state" selectClassName={classes.input} onChange={(next) => onChange(pickState(next))} /></label>
      <label className={classes.field}><span className={classes.label}>City</span>
        <SearchableSelect chevron className={classes.input} value={at.city} disabled={off} placeholder={loc.isLoading ? 'Loading...' : cityPlaceholder(at.state)}
          onChange={(next) => onChange(pickCity(rows, at, next))} options={withCurrent(cities, at.city).map((v) => ({ value: v, label: v }))} /></label>
      <AddressPostcodeField country={countryForState(rows, at.state) ?? ''} value={at.postcode} disabled={off}
        onChange={(postcode) => onChange({ postcode })} onCascadePick={(next) => onChange(pickPostcode(rows, at, next))}
        onResolve={(r) => onChange({ address1: r.address, ...(r.state && r.city ? { state: r.state, city: r.city } : {}) })}
        postcodeChoices={withCurrent(postcodes, at.postcode)} placeholder={loc.isLoading ? 'Loading...' : postcodePlaceholder(at.state, at.city)}
        classes={{ field: classes.field, label: classes.label, select: classes.input, input: classes.input }} />
    </>
  );
}
