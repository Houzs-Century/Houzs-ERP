import type { InfiniteData } from "@tanstack/react-query";
import { getActiveCompanyId } from "../lib/activeCompany";
import { headStartFailed, lazyPage } from "../lib/lazyPage";
import { readPhonePlace } from "../lib/phonePlace";
import { isSavedCopy } from "../lib/query-persist";
import { queryClient } from "../lib/queryClient";
import { listMrpChunkQueries, SO_LIST_MRP } from "../vendor/scm/lib/list-mrp-enrichment-chunks";
import { SO_FILTER_PARAM } from "../vendor/shared/so-list-filter-model";
import type { AuthUser } from "../types";
import { opensOn } from "./firstTab";
import { OPENING_VIEW, ordersListQuery, type SoListPage } from "./ordersList";

export const MobileSalesOrders = lazyPage(() => import("./MobileSalesOrders").then((m) => ({ default: m.MobileSalesOrders })));

/** Fetch the Orders screen's code before the person is named, on a phone that still holds their list from the last visit. */
export function startOrdersCodeIfSeen(): void {
  const seen = queryClient.getQueryCache().findAll({ queryKey: [ordersListQuery(OPENING_VIEW).queryKey[0]] });
  if (seen.length > 0) void MobileSalesOrders.preload().catch(headStartFailed);
}

async function askForOrders(): Promise<void> {
  const list = ordersListQuery(OPENING_VIEW);
  await queryClient.prefetchInfiniteQuery(list);
  const answer = queryClient.getQueryState<InfiniteData<SoListPage>>(list.queryKey);
  if (!answer?.data || answer.status !== "success" || isSavedCopy(answer.dataUpdatedAt)) return;
  const docNos = answer.data.pages.flatMap((page) => page.salesOrders ?? []).map((order) => order.doc_no);
  for (const stock of listMrpChunkQueries(SO_LIST_MRP, docNos, () => false)) void queryClient.prefetchQuery(stock);
}

function startOrdersEarly(user: AuthUser): Promise<unknown> | undefined {
  if (opensOn(user) !== "orders") return undefined;
  const { pathname, search, hash } = window.location;
  const place = readPhonePlace(`${pathname}${search}${hash}`, `${user.id}:${getActiveCompanyId()}`);
  if (place && (place.tab !== "orders" || place.screen.t !== "tab")) return undefined;
  const asked = new URLSearchParams(search);
  if (!asked.has("status") && !asked.has(SO_FILTER_PARAM)) void askForOrders();
  return MobileSalesOrders.preload();
}

/** Ask for the first orders, then their stock figures, and the Orders code while the phone app is still loading. `named` answers once the server has said who this is. */
export async function startOrders(named: Promise<AuthUser | null>): Promise<void> {
  startOrdersCodeIfSeen();
  const user = await named;
  if (user) await startOrdersEarly(user);
}
