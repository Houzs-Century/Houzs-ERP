const QUIET_MS = 400;
const LONGEST_MS = 5_000;

type Timer = ReturnType<typeof setTimeout>;
let holding = false;
let open = 0;
let waiting: (() => void)[] = [];
let quiet: Timer | undefined;
let limit: Timer | undefined;
let asking = false;

function letGo(): void {
  holding = false;
  clearTimeout(quiet);
  clearTimeout(limit);
  quiet = limit = undefined;
  const all = waiting;
  waiting = [];
  for (const go of all) go();
}

function watchForQuiet(): void {
  clearTimeout(quiet);
  // eslint-disable-next-line houzs/no-imperative-timers -- the pause that says the screen has asked for everything it needs
  quiet = holding && open === 0 && waiting.length > 0 ? setTimeout(letGo, QUIET_MS) : undefined;
}

/** Call once at boot, before the app is drawn. Without it `afterTheScreen` asks at once. */
export function holdSideRequests(): void {
  holding = true;
}

/** Counts a request or a code download the first screen waits for. Call the answer when it is over. */
export function countForTheScreen(): () => void {
  open += 1;
  watchForQuiet();
  let over = false;
  return () => {
    if (over) return;
    over = true;
    open -= 1;
    watchForQuiet();
  };
}

/** True while `afterTheScreen` starts its request: nobody waits for that one, so the page timer leaves it out. */
export function isSideRequest(): boolean {
  return asking;
}

/**
 * Asks for something beside the screen (the bell, notices, a menu row) once the first screen after a page load has its
 * own answers, or after five seconds. The server answers a few reads at a time, and these used to stand in that line
 * before the orders someone opened the app for. After the first screen it asks at once.
 */
export async function afterTheScreen<T>(ask: () => Promise<T>): Promise<T> {
  if (holding) {
    await new Promise<void>((go) => {
      waiting.push(go);
      // eslint-disable-next-line houzs/no-imperative-timers -- the longest a side request waits
      limit ??= setTimeout(letGo, LONGEST_MS);
      watchForQuiet();
    });
  }
  asking = true;
  try {
    return ask();
  } finally {
    asking = false;
  }
}
