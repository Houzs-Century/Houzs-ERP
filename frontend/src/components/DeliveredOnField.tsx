import { DateField } from "../vendor/scm/components/DateField";
import { deliveredOnNote, type DeliveredOn } from "../vendor/scm/lib/use-delivered-on";

const RED = "rgb(var(--hz-err))";
const MUTED = "rgb(var(--hz-ink-muted))";

/** "Delivered on": the day the office gives with Delivered, on the desktop
 *  panel and the phone's Proof of Delivery. Text that is no date empties the
 *  box, so the day sent is always the day shown. */
export function DeliveredOnField({ on, disabled }: { on: DeliveredOn; disabled: boolean }) {
  if (!on.box) return null;
  const note = on.error ? { warn: true, text: on.error } : deliveredOnNote(on.day, on.box);
  return (
    <div data-testid="delivered-on">
      <div style={{ fontSize: 11, fontWeight: 700, color: MUTED, letterSpacing: ".04em", textTransform: "uppercase", marginBottom: 6 }}>Delivered on</div>
      <DateField aria-label="Delivered on" value={on.day} min={on.box.min ?? undefined} max={on.box.max} disabled={disabled} invalid={on.error !== null}
        onChange={on.setDay} onInvalid={() => on.setDay("")} />
      <div style={{ fontSize: 11.5, color: note.warn ? RED : MUTED, marginTop: 4 }}>{note.text}</div>
    </div>
  );
}
