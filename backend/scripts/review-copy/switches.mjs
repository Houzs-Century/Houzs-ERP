// The switches the review Worker sets whatever its dashboard says
// (src/review/env.ts, FIXED), for running the app over a copy on this machine.
// tests/reviewSeedMenu.test.mjs holds the two equal.
export const FIXED_SWITCHES = {
  AUTOCOUNT_SYNC_DISABLED: "true",
  AUTOCOUNT_API_URL: "",
  AUTOCOUNT_API_KEY: "",
  ROUTE_CHANGE_SEND_ENABLED: "false",
  SESSION_FALLBACK_ENABLED: "false",
  HOUZS_OWNS_2990: "true",
  COSTING_DISPLAY_ENABLED: "true",
  DP_BOARD_SOURCE: "sql",
};
