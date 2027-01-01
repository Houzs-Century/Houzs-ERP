import { formatDateTime } from "../../lib/utils";

export const SYSTEM_NAME = "Houzs ERP";

export const WORDS = {
  title: "Under maintenance",
  back: "Back around",
  text: "This page opens by itself when it is ready. No need to refresh.",
  late: "It is taking a little longer than expected.",
  typed: "What you typed is still here. Please keep this page open.",
  refused: "Your last press was not accepted. When the system opens, check the list before you press again.",
  clockIn: "Clocking in or out? Please tell HR your time.",
  save: "Save your work now.",
  prepare: "The system cannot be used then. Please finish your work before it starts.",
  workOn: "You can work as usual.",
  reopened: "The system is open again. Please save your work.",
  testing: "Testing during maintenance. Changes are real.",
  wrongCode: "This code does not work for this maintenance.",
  noAnswer: "No answer. Please try again.",
  write: "You can still write to us here. We keep it and read it when the system opens.",
  rate: "You can still rate our service here. We keep your answer.",
  kept: "Thank you. We have it. There is no need to send it again.",
  openAgain: "We are open again",
  unsent: "What you wrote here is not sent yet. Press Send, or close this.",
  closeBox: "Close without sending",
  photoTypes: "Please send a JPG, PNG or WEBP photo.",
  photoTooBig: "This photo is larger than 10 MB. Please send a smaller one.",
} as const;

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAY_MS = 24 * 60 * 60_000;

/** One moment in Malaysian time: "Sat 9 Jan" and "10:00 pm". */
export function spoken(at: number): { day: string; time: string } {
  const [y, mo, d, h, mi] = formatDateTime(new Date(at).toISOString()).split(/\D/).map(Number);
  const day = `${DAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()]} ${d} ${MONTHS[mo - 1]}`;
  return { day, time: `${h % 12 || 12}:${String(mi).padStart(2, "0")} ${h < 12 ? "am" : "pm"}` };
}

/** The time, with the day whenever it is not today. */
export function clockTime(at: number, now: number): string {
  const { day, time } = spoken(at);
  return day === spoken(now).day ? time : `${day}, ${time}`;
}

export function plannedOn(startsAt: number, endsAt: number | null): string {
  const from = spoken(startsAt);
  if (endsAt === null) return `Maintenance on ${from.day}, from ${from.time}.`;
  const to = spoken(endsAt);
  return `Maintenance on ${from.day}, ${from.time} to ${endsAt - startsAt < DAY_MS ? to.time : `${to.day}, ${to.time}`}.`;
}

export const cancelledOn = (startsAt: number): string => `Maintenance on ${spoken(startsAt).day} is cancelled.`;
export const startsAtWords = (time: string): string => `Maintenance starts at ${time}.`;
export const minutesLeft = (ms: number): string => `${Math.max(1, Math.ceil(ms / 60_000))} min`;
/** Keeps "10:00 pm" on one line of a narrow phone. */
export const oneTime = (words: string): string => words.replace(/ (am|pm)\b/g, "\u00a0$1");
