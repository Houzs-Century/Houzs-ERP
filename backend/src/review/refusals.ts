import type { ReviewAccount } from "./proof";

/** Nobody reaches these on the copy: connectors, point of sale, two-step set-up and the routes machines call. */
export const CLOSED = [
  "/.well-known",
  "/api/mcp",
  "/api/pos",
  "/api/pos-device",
  "/api/pos-admin",
  "/api/totp",
  "/api/auth/totp",
  "/api/auth/bootstrap",
  "/api/sync",
  "/api/mail-center/inbound",
  "/api/chat-callback",
  "/api/assr-form-intake",
  "/api/delivery-sheet",
  "/api/connect",
  "/api/public/meetings",
] as const;

/** A guest's booking page, only for a link or a booking made in the copy: the stand-in answers it. */
const COPY_BOOKING = /^\/api\/public\/meetings\/(links\/demo-[a-f0-9]{12}(\/(day|slots|book))?|bookings\/[a-f0-9]{64}(\/cancel)?)$/;

export const isClosed = (path: string): boolean =>
  !COPY_BOOKING.test(path) && CLOSED.some((p) => path === p || path.startsWith(`${p}/`));

function namesByEitherReading(segment: string | undefined, id: number | null): boolean {
  if (segment === undefined || id === null) return false;
  try {
    const text = decodeURIComponent(segment);
    return Number.parseInt(text, 10) === id || Number(text) === id;
  } catch {
    return true;
  }
}

/** True for a change that would lock out the next reviewer: a password, or the review account, its role or its position. */
export function changesReviewAccount(method: string, path: string, account: ReviewAccount): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  const [, , area, target] = path.split("/");
  switch (area) {
    case "auth":
      return target === "me" || target === "reset" || target === "accept-invite";
    case "users":
      return target === "me" || namesByEitherReading(target, account.id);
    case "field-pin":
      return namesByEitherReading(target, account.id);
    case "roles":
      return namesByEitherReading(target, account.roleId);
    case "positions":
    case "position-capabilities":
    case "position-policy":
      return namesByEitherReading(target, account.positionId);
    case "departments":
      return namesByEitherReading(target, account.departmentId);
    default:
      return false;
  }
}
