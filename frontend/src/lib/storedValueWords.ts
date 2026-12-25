import { humaniseStatusKey } from "../../../shared/src/vendor/scm/lib/status-pill";
import { formatDateTime } from "./utils";

const STORED_CODE = /^[A-Z]+(?:_[A-Z]+)+$/;
const STORED_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d/;

export function storedValueWords(raw: string): string {
  if (STORED_CODE.test(raw)) return humaniseStatusKey(raw);
  return STORED_TIME.test(raw) ? formatDateTime(raw) : raw;
}
