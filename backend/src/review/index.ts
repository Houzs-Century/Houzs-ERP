import "./install-guard";
import erp from "../index";
import { reviewHandler } from "./handler";

export default { fetch: reviewHandler(erp) };
