import { lazyPage } from "../lib/lazyPage";

/** The "you can't open this" page, for the first load of the app: only a person who is refused downloads it. */
export const Forbidden = lazyPage(() => import("./Forbidden").then((m) => ({ default: m.Forbidden })));
