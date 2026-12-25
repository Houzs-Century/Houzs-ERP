
const LOGIN_LINK = /(https?:\/\/[^\s"'<>]*)?\/(invite|reset|reset-password|accept-invite)(\/[A-Za-z0-9._~%-]{8,}|\?[^\s"'<>]*?token=[^\s"'<>&]{8,})[^\s"'<>]*|(https?:\/\/[^\s"'<>]*)?\/3pl\/setup#t=[^\s"'<>]+/gi;

export const HIDDEN_LINK = "[sign-in link hidden]";

/** Replace every invite, reset and 3PL set-up link in a text or HTML body. */
export function maskLoginLinks(body: string | null | undefined): string {
  if (!body) return body ?? "";
  return body.replace(LOGIN_LINK, HIDDEN_LINK);
}
