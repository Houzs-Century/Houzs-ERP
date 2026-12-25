import type { ReactElement } from "react";
import { FIELD, INPUT, CARD, STEP } from "./guest-booking-styles";
import { OTHER, type BookingForm, type Company } from "./guest-booking";

type Props = { bookingForm: BookingForm; onChange: (next: BookingForm) => void; companies: Company[]; departments: string[]; isOurCompany: boolean; audience: string | undefined };

export function GuestDetailsSection({ bookingForm, onChange, companies, departments, isOurCompany, audience }: Props): ReactElement {
  return (
    <section className={CARD}>
      <div className={STEP}>1 · Who is booking</div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={FIELD}>Company
          <select className={INPUT} value={bookingForm.company} onChange={(event) => onChange({ ...bookingForm, company: event.target.value, department: "" })}>
            <option value="">Choose your company</option>
            {companies.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            {audience !== "staff" && <option value={OTHER}>Another company (visitor)</option>}
          </select>
        </label>
        {bookingForm.company === OTHER ? (
          <label className={FIELD}>Your company name<input className={INPUT} autoComplete="organization" placeholder="e.g. ABC Trading Sdn Bhd" value={bookingForm.otherCompany} onChange={(event) => onChange({ ...bookingForm, otherCompany: event.target.value })} /></label>
        ) : (
          <label className={FIELD}>Department
            <select className={INPUT} disabled={!isOurCompany || !departments.length} value={bookingForm.department} onChange={(event) => onChange({ ...bookingForm, department: event.target.value })}>
              <option value="">{isOurCompany ? "Choose your department" : "Choose a company first"}</option>
              {departments.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={FIELD}>Your name<input className={INPUT} autoComplete="name" value={bookingForm.name} onChange={(event) => onChange({ ...bookingForm, name: event.target.value })} /></label>
        <label className={FIELD}>Phone<input className={INPUT} inputMode="tel" autoComplete="tel" placeholder="+60 12-345 6789" value={bookingForm.phone} onChange={(event) => onChange({ ...bookingForm, phone: event.target.value })} /></label>
      </div>
      <label className={FIELD}>Email (we send the confirmation here)<input className={INPUT} type="email" autoComplete="email" placeholder="you@company.com" value={bookingForm.email} onChange={(event) => onChange({ ...bookingForm, email: event.target.value })} /></label>
    </section>
  );
}
