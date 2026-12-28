import { tms, TmsError } from "../../lib/tmsClient";

const RETRY_MINUTES = { least: 30, most: 1440 } as const;
const LONGEST: Record<Exclude<keyof WarehouseForm, "senderPostcode">, number> = {
  senderName: 64, senderPhone: 30, senderAddress: 256, deliveryManName: 64, deliveryManPhone: 30,
};

/** What the company sets for itself. The TMS may add fields; a save sends back the ones this page does not know. */
export interface CompanyCourierSettings {
  bookingRetryMinutes: number;
  updatedAt: string | null;
}

interface SenderDetails {
  name: string;
  phone: string;
  address: string;
  postcode: string;
}

interface DeliveryMan {
  name: string;
  phone: string;
}

export interface WarehouseCourierSettings {
  warehouseId: string;
  code: string;
  name: string;
  isActive: boolean;
  sender: SenderDetails | null;
  deliveryMan: DeliveryMan | null;
  updatedAt: string | null;
}

export interface WarehouseForm {
  senderName: string;
  senderPhone: string;
  senderAddress: string;
  senderPostcode: string;
  deliveryManName: string;
  deliveryManPhone: string;
}

export type FormProblems = Partial<Record<keyof WarehouseForm, string>>;

/** Somebody saved other details after this person opened them. `latest` is what is saved now. */
export class ChangedMeanwhile<T> extends Error {
  readonly latest: T;

  constructor(message: string, latest: T) {
    super(message);
    this.name = "ChangedMeanwhile";
    this.latest = latest;
  }
}

export const getCompanySettings = (signal: AbortSignal | null): Promise<CompanyCourierSettings> =>
  tms.get<CompanyCourierSettings>("/settings/company", { signal });

export const getWarehouseSettings = async (signal: AbortSignal | null): Promise<WarehouseCourierSettings[]> =>
  (await tms.get<{ warehouses: WarehouseCourierSettings[] }>("/settings/warehouses", { signal })).warehouses;

/** The minutes typed, or null when they are not whole minutes from 30 to 1440. */
export function readMinutes(text: string): number | null {
  const typed = text.trim();
  if (!/^\d+$/.test(typed)) return null;
  const minutes = Number(typed);
  return minutes >= RETRY_MINUTES.least && minutes <= RETRY_MINUTES.most ? minutes : null;
}

export function formOf({ sender, deliveryMan }: WarehouseCourierSettings): WarehouseForm {
  return {
    senderName: sender?.name ?? "",
    senderPhone: sender?.phone ?? "",
    senderAddress: sender?.address ?? "",
    senderPostcode: sender?.postcode ?? "",
    deliveryManName: deliveryMan?.name ?? "",
    deliveryManPhone: deliveryMan?.phone ?? "",
  };
}

function trimmed(form: WarehouseForm): WarehouseForm {
  return {
    senderName: form.senderName.trim(),
    senderPhone: form.senderPhone.trim(),
    senderAddress: form.senderAddress.trim(),
    senderPostcode: form.senderPostcode.trim(),
    deliveryManName: form.deliveryManName.trim(),
    deliveryManPhone: form.deliveryManPhone.trim(),
  };
}

export function sameForm(a: WarehouseForm, b: WarehouseForm): boolean {
  const left = trimmed(a);
  const right = trimmed(b);
  return (Object.keys(left) as Array<keyof WarehouseForm>).every((field) => left[field] === right[field]);
}

/** What is missing or too long in the form, by field. The TMS checks the phone numbers and says what is wrong with them. */
export function formProblems(form: WarehouseForm): FormProblems {
  const details = trimmed(form);
  const { senderName, senderPhone, senderAddress, senderPostcode, deliveryManName, deliveryManPhone } = details;
  const problems: FormProblems = {};
  if (!senderName) problems.senderName = "Enter the sender's name.";
  if (!senderPhone) problems.senderPhone = "Enter the sender's phone.";
  if (!senderAddress) problems.senderAddress = "Enter the address.";
  if (!/^\d{5}$/.test(senderPostcode)) problems.senderPostcode = "The postcode must be 5 digits.";
  if (deliveryManPhone && !deliveryManName) problems.deliveryManName = "Enter a name too, or clear the phone.";
  if (deliveryManName && !deliveryManPhone) problems.deliveryManPhone = "Enter a phone too, or clear the name.";
  for (const field of Object.keys(LONGEST) as Array<keyof typeof LONGEST>) {
    const { length } = details[field];
    if (length > LONGEST[field]) problems[field] = `Use at most ${LONGEST[field]} characters. This has ${length}.`;
  }
  return problems;
}

async function readBeforeSaving<T>(reading: Promise<T>): Promise<T> {
  try {
    return await reading;
  } catch (error) {
    if (!(error instanceof TmsError) || !error.transient) throw error;
    throw new TmsError("The connection was lost before anything was sent. Please try again.", { status: error.status, code: error.code, transient: false });
  }
}

/** Saves the retry time over the settings as they are now, unless somebody changed that time since `opened`. */
export async function saveRetryMinutes(opened: CompanyCourierSettings, minutes: number): Promise<CompanyCourierSettings> {
  const latest = await readBeforeSaving(getCompanySettings(null));
  if (latest.bookingRetryMinutes === minutes && latest.updatedAt !== null) return latest;
  if (latest.bookingRetryMinutes !== opened.bookingRetryMinutes) {
    throw new ChangedMeanwhile(`This was changed to ${latest.bookingRetryMinutes} minutes after you opened the page.`, latest);
  }
  const { updatedAt: _savedAt, ...fields } = latest;
  return tms.put<CompanyCourierSettings>("/settings/company", { ...fields, bookingRetryMinutes: minutes });
}

/** Saves one warehouse, unless somebody changed it since `opened`. */
export async function saveWarehouse(opened: WarehouseCourierSettings, form: WarehouseForm): Promise<WarehouseCourierSettings> {
  const latest = (await readBeforeSaving(getWarehouseSettings(null))).find(({ warehouseId }) => warehouseId === opened.warehouseId);
  if (!latest) throw new Error("This warehouse is no longer in the list. Please refresh the page.");
  if (sameForm(formOf(latest), form)) return latest;
  if (!sameForm(formOf(latest), formOf(opened))) {
    throw new ChangedMeanwhile("This warehouse was changed after you opened it.", latest);
  }
  const details = trimmed(form);
  return tms.put<WarehouseCourierSettings>(`/settings/warehouses/${opened.warehouseId}`, {
    sender: { name: details.senderName, phone: details.senderPhone, address: details.senderAddress, postcode: details.senderPostcode },
    deliveryMan: details.deliveryManName ? { name: details.deliveryManName, phone: details.deliveryManPhone } : null,
  });
}
