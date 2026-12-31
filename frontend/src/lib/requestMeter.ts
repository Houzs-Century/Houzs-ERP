import type { WaitKind } from "./pageSplit";
import { meter, type ScreenWait } from "./requestCorrelation";

type Listener = (kind: WaitKind, startedAt: number) => (timing: string | null) => void;

/** What was over before the meter came. Ask before `onRequestStarted`, which lets go of it. */
export const endedBeforeTheMeter = (): ScreenWait[] => meter.early.filter((wait) => wait.to);

/** The page-speed meter's way to learn when a request starts and ends. What is out by then is handed to it. */
export function onRequestStarted(listener: Listener): void {
  const hear = (wait: ScreenWait) => {
    const ended = listener(wait.kind, wait.from);
    wait.end = () => ended(wait.timing ?? null);
  };
  for (const wait of meter.early) if (!wait.to) hear(wait);
  meter.early = [];
  meter.hear = hear;
}
