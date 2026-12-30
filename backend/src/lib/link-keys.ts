const KEY_IN_PATH = /(\/(?:invite|reset|survey|book|portal\/(?:case|supplier)(?:\/[^/\s"'<>]+)?|portal\/order|track-order|d|c|b|t)\/)[A-Za-z0-9._~%-]{8,}/g;
const KEY_IN_QUERY = /([?&#](?:token|t|invite|sso|login-as)=)[^\s"'<>&#]{8,}/g;

/** Text for a log, with the secret part of every public link (invite, reset, survey, booking, share, portal, order tracking) removed. */
export const hideLinkKeys = (text: string): string => text.replace(KEY_IN_PATH, "$1:token").replace(KEY_IN_QUERY, "$1:token");
