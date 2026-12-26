/** Said to the person whose password was just set from a reset link. */
export const SET_YOUR_PIN_AGAIN = "Set your cashier PIN again.";
/** Said to the administrator who set somebody's password. */
export const PIN_CLEARED_FOR_THEM = "Their cashier PIN was cleared. Set it again.";

export const pinNotice = (res: unknown): string =>
  (res as { pos_pin_cleared?: boolean } | null | undefined)?.pos_pin_cleared ? ` ${PIN_CLEARED_FOR_THEM}` : "";
