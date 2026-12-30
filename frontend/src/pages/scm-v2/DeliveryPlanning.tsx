
import { useMemo, useRef, useState } from 'react';
import { JobDetailPanel, panelTargetOf, rowDocumentPath, type JobPanelTarget } from '../../components/scm-v2/JobDetailPanel';
import { useNavigate } from 'react-router-dom';
import { useStickyFilters } from '../../hooks/useStickyFilters';
import { MapPinned, Truck, Plus, MessageSquare, CalendarClock, ChevronDown, RefreshCw } from 'lucide-react';
import { Button } from '../../components/Button';
import { PageHeader } from '../../components/Layout';
import { AnchoredMenu } from '../../components/AnchoredMenu';
import { DeliveryFieldsDrawer } from '../../vendor/scm/components/DeliveryFieldsDrawer';
import { NewDpOrderDrawer } from '../../vendor/scm/components/NewDpOrderDrawer';
import { SetJobDateDrawer } from '../../vendor/scm/components/SetJobDateDrawer';
import { CrewHistoryDrawer } from '../../vendor/scm/components/CrewHistoryDrawer';
import { ScheduleDpOrderDrawer } from '../../vendor/scm/components/ScheduleDpOrderDrawer';
import { useBoardRefresh } from '../../vendor/scm/lib/board-change-poll';
import { ScheduleTripDrawer } from '../../vendor/scm/components/ScheduleTripDrawer';
import { UntickAfterMenu } from '../../vendor/scm/components/UntickAfterMenu';
import { useUntickAfter } from '../../vendor/scm/lib/useUntickAfter';
import { SendDeliveryMessageModal, SKIP_LABEL, docsOnTwoDates, doIdsOfRows, failedNote, sendInChunks, statusNotMovedNote, type SendMessageKind } from '../../vendor/scm/components/SendDeliveryMessageModal';
import { phoneKey } from '../../vendor/scm/lib/driver-info-send';
import { isDpDelivery } from '../../vendor/scm/lib/dp-message';
import { isDpSendKind } from '../../../../shared/src/lib/dp-message-kinds';
import { planBulkMessageStatus, TO_SEND_DRIVER_INFO } from '../../vendor/scm/lib/bulk-message-status';
import {
  DeliveryPlanningBoard,
  RegionChips,
  regionTabsFrom,
  isDp,
  isAssr,
  isProject,
  dpLabel,
  rowIdOf,
  soDocNosFromSelection,
} from '../../vendor/scm/components/DeliveryPlanningBoard';
import { DELIVERY_PLANNING_LAYOUT_PRESETS, LAYOUT_PRESET_REGION } from '../../vendor/scm/lib/deliveryPlanningLayouts';
import { RowColorModal } from './RowColorModal';
import { NextDayPlan } from './NextDayPlan';
import { AcceptDatesItem } from '../../vendor/scm/components/AcceptDatesItem';
import { addDays } from '../../lib/dateRangePresets';
import { todayIso } from '../../lib/tableHighlight';
import { useAcceptSuggestedDates } from '../../vendor/scm/lib/use-accept-suggested-dates';
import { useDateSuggestions } from '../../vendor/scm/lib/use-date-suggestions';
import { ViewsBar, type ViewsPageFilters } from '../../components/ViewsBar';
import { publishViewHandle } from '../../components/viewHandleStore';
import { isUndatedBalance, DELIVERY_STATE_LABEL } from '../../vendor/scm/lib/delivery-planning-queries';
import { itDetailOf } from '../../vendor/scm/lib/authed-fetch';
import { useDeliveryRowMarks, type RowMarkColour } from '../../vendor/scm/lib/delivery-row-mark';
import { boardReadState, useBandedBoard, useBoardCounts, sumDelivered } from '../../vendor/scm/lib/delivery-board-bands';
import { BoardLoadStatus, stillLoadingMessage } from '../../vendor/scm/components/BoardLoadStatus';
import { CONVERT_HELP, POSTAGE_TAB, POSTAGE_TAB_HELP, usePostagePlanning } from '../../vendor/scm/lib/postage-planning';
import { DeliveryStateTabs } from '../../vendor/scm/components/DeliveryStateTabs';
import { LOCKED_VIEW, POSTAGE_VIEW_PARAM } from '../../vendor/scm/lib/postage-locks';
import { PostagePlanningTab } from './PostagePlanningTab';
import { useDeliveryRowOrder, useSetRowOrder, orderComparator, mergeShownOrder } from '../../vendor/scm/lib/delivery-row-order';
import { compareByDeliverySlot } from '../../vendor/scm/lib/delivery-date-group';
import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { useNotReadyChoice } from '../../vendor/scm/components/NotReadyChoiceDialog';
import { AddressCheckListDialog } from '../../vendor/scm/components/AddressCheckListDialog';
import { convertSummary } from '../../vendor/scm/lib/convert-not-ready';
import { transferToLabel } from '../../lib/convertScope';
import {
  useConvertSosToDo,
  type ConvertNeedsAddress,
  useCancelDpOrder,
  useScheduleDelivery,
  useAddAssrLeg,
  assrJobKindLabel,
  useDeliveryMessageStatuses,
  useSendDeliveryMessages,
  useSyncDeliveryContacts,
  useUpdateDeliveryFields,
  filterOrdersByRegion,
  planningCountsFrom,
  type PlanningOrder,
  type PlanningCounts,
} from '../../vendor/scm/lib/delivery-planning-queries';
import { useDrivers } from '../../vendor/scm/lib/drivers-queries';
import { useLorries } from '../../vendor/scm/lib/lorries-queries';
import { useMayReadScmArea } from '../../hooks/peopleReads';
import { useAuth } from '../../auth/AuthContext';
import { capability } from '../../auth/capabilities';
import { canOperateDeliveryOrders } from '../../auth/salesAccess';

const ASSR_DATE_KINDS: ReadonlySet<SendMessageKind> = new Set<SendMessageKind>(['delivery', 'amend']);

const ASSR_DIRECT_KINDS: ReadonlySet<SendMessageKind> = new Set<SendMessageKind>(['postpone', 'reminder_1', 'reminder_2', 'reminder_3']);

const assrCapableKind = (k: SendMessageKind): boolean =>
  k === 'assr_arrangement' || k === 'driver_info' || ASSR_DATE_KINDS.has(k) || ASSR_DIRECT_KINDS.has(k);

const linkedPageFilters = (params: URLSearchParams): Record<string, string> | null => {
  const values: Record<string, string> = {};
  for (const key of ['state', 'region']) {
    const v = (params.get(key) ?? '').toUpperCase();
    if (v && v !== 'ALL') values[key] = v;
  }
  return Object.keys(values).length > 0 ? values : null;
};

export const DeliveryPlanning = () => {
  const navigate = useNavigate();
  const [jobPanel, setJobPanel] = useState<JobPanelTarget | null>(null);
  const askConfirm = useConfirm();
  const notify = useNotify();
  const { user, can, pageAccess } = useAuth();
  /* Creating a DO is the Office department's job (owner 2026-07-17), and the
     backend now 403s the Sales cohort on every /delivery-orders-mfg write. This
     board is reachable on scm.transportation.*, so the convert actions carried no
     DO gate of their own — same ONE helper as every other DO control. */
  const canConvertToDo = canOperateDeliveryOrders(user, can, pageAccess);
  /* Sticky state/region tabs (owner 2026-08-19 "页签被清掉"): same layered
     rule the Projects / Sales lists use — the URL stays authoritative (links
     and refresh unchanged), and with NO param in the URL the last-used pair is
     restored, so opening an SO (which replaces this workspace tab) and coming
     back through the sidebar lands on the tabs the operator left. */
  const [params, setParams] = useStickyFilters('delivery-planning', ['state', 'region']);
  const postageOn = capability(user, 'scm.postage.on');
  const askedState = (params.get('state') ?? 'ALL').toUpperCase();
  const activeState = askedState === POSTAGE_TAB && !postageOn ? 'ALL' : askedState;
  const activeRegion = (params.get('region') ?? 'ALL').toUpperCase();
  const planDate = params.get('plan');
  const setPlanDate = (date: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (date) next.set('plan', date); else next.delete('plan');
    return next;
  }, { replace: true });
  const [linkedFilters] = useState(() => linkedPageFilters(params));

  const [editing, setEditing] = useState<PlanningOrder | null>(null);
  /* Manual colour marks (owner 2026-09-26): a row's context menu opens the
     palette; the board tints the row from the same shared query. */
  const [coloringRow, setColoringRow] = useState<PlanningOrder | null>(null);
  const rowMarks = useDeliveryRowMarks().data;
  /* Manual drag order (owner 2026-09-26): the board sorts by it while no column
     sort is active; a drag persists the new order of the displayed rows. The
     DEFAULT beneath it (owner follow-up 2026-10-23) is EFFECTIVE delivery date,
     earliest first — so a board nobody has dragged opens date-ordered, and
     within each All-view month bucket the rows stay date-ordered. Inside a day
     each lorry reads earliest Time Slot first. A manual drag still wins for the
     rows it placed (orderComparator ranks them first; the rest, and a board with
     no saved order, fall through to the date sort), and a clicked column header
     overrides both as always. */
  const rowOrder = useDeliveryRowOrder().data;
  const setRowOrder = useSetRowOrder();
  const orderSort = useMemo(() => {
    const cmp = orderComparator(rowOrder ?? []);
    return (a: PlanningOrder, b: PlanningOrder) =>
      cmp(rowIdOf(a), rowIdOf(b)) || compareByDeliverySlot(a, b);
  }, [rowOrder]);
  const [showNewDp, setShowNewDp] = useState(false);
  const newTransferId = params.get('newTransfer');
  const [schedulingDp, setSchedulingDp] = useState<PlanningOrder | null>(null);
  /* A service case's date is confirmed from its row menu (one-field drawer). An
     SO's date, driver and lorry are set in their own cells, so its row menu no
     longer opens the trip drawer (owner 2026-10-26); the bulk bar still does. */
  const [datingAssr, setDatingAssr] = useState<PlanningOrder | null>(null);
  const [crewHistoryRow, setCrewHistoryRow] = useState<PlanningOrder | null>(null);
  const cancelDp = useCancelDpOrder();

  const cancelDpRow = async (o: PlanningOrder) => {
    const id = String(o.so_doc_no ?? '').replace(/^DP:/, '');
    if (!id) return;
    const ok = await askConfirm({
      title: `Cancel this ${dpLabel(o).toLowerCase()} job?`,
      body: o.dp_no
        ? `${o.dp_no} will be cancelled and removed from its trip.`
        : 'The job will be cancelled. It has not been scheduled yet.',
      confirmLabel: 'Cancel job',
    });
    if (!ok) return;
    try {
      const res = await cancelDp.mutateAsync(id);
      if (res?.stopRemoved?.failed) {
        notify({ title: 'Cancelled, but the trip stop stayed', body: res.stopRemoved.reason ?? 'Remove it from the trip manually.', tone: 'error' });
      } else if (res?.lorryUnblocked?.failed) {
        notify({ title: 'Cancelled, but the lorry is still blocked', body: `Clear its unavailable window in Fleet Maintenance: ${res.lorryUnblocked.reason ?? 'unknown error'}.`, tone: 'error' });
      } else {
        notify({ title: 'Job cancelled', body: 'It is off the board and off its trip.' });
      }
    } catch (e) {
      notify({ title: 'Cancel failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
    }
  };

  const [sel, setSel] = useState<Set<string>>(new Set());
  const { prefs: untickPrefs, setPrefs: setUntickPrefs, onRowsSaved } = useUntickAfter(setSel);
  const scheduledKeysRef = useRef<string[]>([]);
  const closeScheduling = () => {
    onRowsSaved('schedule', scheduledKeysRef.current);
    scheduledKeysRef.current = [];
    setScheduling(false);
  };
  const convertSos = useConvertSosToDo();
  const notReadyChoice = useNotReadyChoice();
  const [addressChecks, setAddressChecks] = useState<{ created: number; rows: ConvertNeedsAddress[] } | null>(null);

  const updateFields = useUpdateDeliveryFields();
  const [settingStatus, setSettingStatus] = useState(false);
  const setTickedStatus = async (status: string) => {
    const plan = planBulkMessageStatus(allOrders.filter((o) => sel.has(rowIdOf(o))), status);
    setSettingStatus(true);
    const results = await Promise.allSettled(plan.targets.map(({ target }) => updateFields.mutateAsync({ ...target, deliveryMessageStatus: status })));
    setSettingStatus(false);
    const failed = plan.targets.filter((_, i) => results[i]!.status === 'rejected');
    const parts = [`Set ${plan.targets.length - failed.length} row${plan.targets.length - failed.length === 1 ? '' : 's'} to "${status}".`];
    if (plan.alreadySet) parts.push(`${plan.alreadySet} already on it.`);
    if (plan.notApplicable) parts.push(`${plan.notApplicable} project row${plan.notApplicable === 1 ? '' : 's'} skipped (no message status).`);
    if (plan.undatedBalance) parts.push(`${plan.undatedBalance} Balance row${plan.undatedBalance === 1 ? '' : 's'} skipped (no delivery date yet).`);
    if (failed.length) parts.push(`Failed ${failed.length}: ${failed.map(({ order }) => order.ref || order.so_doc_no).join(', ')}.`);
    void notify({
      title: failed.length ? 'Status change finished with failures' : 'Status changed',
      body: parts.join(' '),
      tone: failed.length ? 'error' : 'info',
    });
  };

  const [scheduling, setScheduling] = useState(false);

  const sched = useScheduleDelivery();
  const addAssrLeg = useAddAssrLeg();
  const mayReadFleet = useMayReadScmArea('scm.transportation.drivers');
  const { data: drivers = [] } = useDrivers({ enabled: mayReadFleet });
  const { data: lorries = [] } = useLorries({ enabled: mayReadFleet });

  const addTripLikeRow = (row: PlanningOrder) => {
    if (!isAssr(row) || !row.job_kind) return;
    addAssrLeg.mutate(
      { assrId: String(row.assr_id ?? ''), legType: row.job_kind },
      {
        onSuccess: (res) => void notify({
          title: 'Trip added',
          body: `${row.ref ?? 'This case'} — ${assrJobKindLabel(row.job_kind)} #${res.leg?.seq ?? ''} added. Set its date, lorry and crew on the board.`,
        }),
        onError: (err) => notify({
          title: 'Could not add the trip',
          body: err instanceof Error ? `${err.message}${itDetailOf(err)}` : 'Something went wrong.',
          tone: 'error',
        }),
      },
    );
  };

  const runConvert = async (docNos: string[]) => {
    const wanted = [...new Set(docNos.filter(Boolean))];
    if (wanted.length === 0 || convertSos.isPending) return;
    try {
      const res = await convertSos.mutateAsync({ docNos: wanted, chooseNotReady: notReadyChoice.ask });
      if (res.cancelled) return;
      setSel(new Set());
      if (res.needsAddress.length > 0) setAddressChecks({ created: res.converted.length, rows: res.needsAddress });
      const onlyChecks = res.needsAddress.length > 0 && res.skipped.length + res.failed.length + res.leftNotReady.length === 0;
      if (!onlyChecks) notify(convertSummary(res));
    } catch (e) {
      notify({ title: 'Transfer failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
    }
  };

  const convertOne = (o: PlanningOrder) => { void runConvert([o.so_doc_no]); };
  const moveState = async (o: PlanningOrder, state: 'PENDING_SCHEDULE' | null) => {
    try {
      await sched.mutateAsync({ type: 'so', id: o.so_doc_no, deliveryState: state });
      void notify({
        title: state ? 'Moved to Pending Schedule' : 'Back to Pending Delivery',
        body: state
          ? `${o.so_doc_no} can be arranged now; its Stock column still shows what is ready.`
          : `${o.so_doc_no} follows its stock again: if every item is still ready it stays in Pending Schedule.`,
      });
    } catch (e) {
      void notify({ title: 'Not moved', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
    }
  };

  const openRow = (o: PlanningOrder) => {
    if (isProject(o)) { const to = rowDocumentPath(o); if (to) navigate(to); return; }
    if (isDp(o)) { setJobPanel(panelTargetOf(o)); return; }
    if (isAssr(o)) {
      if (o.assr_id != null) navigate(`/assr/${o.assr_id}`);
    } else {
      navigate('/scm/sales-orders/' + o.so_doc_no);
    }
  };

  const selectedSoDocNos = (): string[] => soDocNosFromSelection(sel);

  const convertSelected = async () => {
    const docNos = selectedSoDocNos();
    if (docNos.length === 0) return;
    if (!(await askConfirm({
      /* SINGULAR "Delivery Order" even for many sources: the label names the
         document TYPE being produced, not the count (owner rule 2026-08-17). */
      title: `Transfer ${docNos.length} sales order${docNos.length === 1 ? '' : 's'} to Delivery Order?`,
      body: 'Each selected Sales Order’s still-undelivered lines become a new Delivery Order (one DO per SO). Fully delivered orders are skipped.',
      confirmLabel: `Transfer ${docNos.length}`,
    }))) return;
    await runConvert(docNos);
  };

  /* Fetch EVERY region once (region=ALL) and filter by the active region chip in
     the browser (filterOrdersByRegion below) — the same instant, no-refetch
     pattern the state tabs already use, and the mobile board already uses. The
     old per-region fetch re-ran the whole server board assembly on every chip
     click, so the region row felt frozen (owner 2026-10-19 "filter 没反应");
     locally it is instant and the region chip no longer triggers a load. */
  const readState = boardReadState(activeState);
  const boardRefresh = useBoardRefresh({ changeFeed: true, countsState: readState });
  const bands = useBandedBoard({ state: readState, first: 1 });
  const boardCounts = useBoardCounts(true).data;
  const serverCounts = boardCounts?.counts_by_region;
  const onPostageTab = activeState === POSTAGE_TAB;
  const onStockLocked = onPostageTab && params.get(POSTAGE_VIEW_PARAM) === LOCKED_VIEW;
  const postage = usePostagePlanning(onPostageTab);
  const [postageSel, setPostageSel] = useState<ReadonlySet<string>>(new Set());
  const isLoading = bands.firstLoading;
  const error = bands.parts.length === 0 && bands.failed ? bands.failed.error : null;

  const regionTabs = useMemo(() => regionTabsFrom(bands.regions), [bands.regions]);
  const activeRegionLabel = regionTabs.find((r) => r.key === activeRegion)?.label ?? 'All';

  const setState = (s: string) => {
    const next = new URLSearchParams(params);
    if (s === 'ALL') next.delete('state'); else next.set('state', s);
    next.delete(POSTAGE_VIEW_PARAM);
    setParams(next, { replace: true });
  };
  const setRegion = (r: string) => {
    const next = new URLSearchParams(params);
    if (r === 'ALL') next.delete('region'); else next.set('region', r);
    setParams(next, { replace: true });
  };
  const resetView = () => {
    const next = new URLSearchParams(params);
    next.delete('state');
    next.delete('region');
    next.delete(POSTAGE_VIEW_PARAM);
    setParams(next, { replace: true });
  };

  const regionsLoaded = bands.regions != null;
  const viewFilters = useMemo<ViewsPageFilters>(() => {
    const values: Record<string, string> = {};
    if (activeState !== 'ALL') values.state = activeState;
    if (activeRegion !== 'ALL') values.region = activeRegion;
    return {
      values,
      labels: { state: 'State', region: 'Region' },
      options: {
        state: new Map(Object.entries(DELIVERY_STATE_LABEL)),
        region: regionsLoaded
          ? new Map(regionTabs.filter((r) => r.key !== 'ALL').map((r) => [r.key, r.label] as const))
          : null,
      },
      apply: (next) => {
        const merged = new URLSearchParams(params);
        for (const key of ['state', 'region']) {
          if (next[key]) merged.set(key, next[key]);
          else merged.delete(key);
        }
        setParams(merged, { replace: true });
      },
      linked: linkedFilters,
    };
  }, [activeState, activeRegion, regionsLoaded, regionTabs, params, setParams, linkedFilters]);

  const fetchedOrders = bands.orders;
  const dateSuggestions = useDateSuggestions(fetchedOrders, bands.complete && (activeState === 'ALL' || activeState === 'PENDING_SCHEDULE'), bands.failed != null);
  const regionKeys = useMemo(() => new Set(regionTabs.map((r) => r.key)), [regionTabs]);
  const allOrders = useMemo<PlanningOrder[]>(
    () => filterOrdersByRegion(fetchedOrders, activeRegion, regionKeys),
    [fetchedOrders, activeRegion, regionKeys],
  );
  const acceptDates = useAcceptSuggestedDates(allOrders.filter((o) => sel.has(rowIdOf(o))), dateSuggestions.byRow, sched);
  const counts = useMemo<PlanningCounts>(() => {
    const server = serverCounts?.[regionKeys.has(activeRegion) ? activeRegion : 'ALL'];
    if (!bands.complete && server) return server;
    const c = planningCountsFrom(allOrders);
    if (readState === 'ALL') return c;
    const d = sumDelivered(bands.parts);
    const delivered = activeRegion === 'ALL' ? d.total : (d.byRegion[activeRegion] ?? 0);
    return { ...c, DELIVERED: delivered, ALL: c.ALL + delivered };
  }, [allOrders, serverCounts, bands.complete, bands.parts, activeRegion, regionKeys, readState]);

  const postageRows = useMemo(
    () => (postage.data ? filterOrdersByRegion(postage.data.rows, activeRegion, regionKeys) : null),
    [postage.data, activeRegion, regionKeys],
  );
  const postageCount = postageRows?.length ?? boardCounts?.postage_by_region?.[regionKeys.has(activeRegion) ? activeRegion : 'ALL'] ?? null;
  const postageTab = postageOn ? { count: postageCount } : null;
  const postageTicked = (postageRows ?? []).filter((o) => postageSel.has(o.so_doc_no));

  const selectedOrders = useMemo<PlanningOrder[]>(() => {
    return allOrders.filter((o) => o.row_type === 'so' && sel.has(rowIdOf(o)));
  }, [allOrders, sel]); // eslint-disable-line react-hooks/exhaustive-deps

  const soDocNos = useMemo(
    () => [...new Set(allOrders.filter((o) => o.row_type === 'so' || o.row_type === 'assr' || isDpDelivery(o)).map((o) => o.so_doc_no))].sort(),
    [allOrders],
  );
  const { data: msgStatuses } = useDeliveryMessageStatuses(soDocNos);

  const [sendingRows, setSendingRows] = useState<PlanningOrder[] | null>(null);
  const [sendKind, setSendKind] = useState<SendMessageKind>('delivery');
  const [sendMenuOpen, setSendMenuOpen] = useState(false);
  const [oneTimeOpen, setOneTimeOpen] = useState(false);
  const sendMenuAnchorRef = useRef<HTMLDivElement | null>(null);
  const [bulkMenuOpen, setBulkMenuOpen] = useState(false);
  if (bulkMenuOpen && sel.size === 0) setBulkMenuOpen(false);
  /* Ticked Service Case legs - they send their own Service Arrangement (HC-0171). */
  const selectedAssrRows = allOrders.filter((o) => isAssr(o) && sel.has(rowIdOf(o)));
  const selectedDpRows = allOrders.filter((o) => isDpDelivery(o) && sel.has(rowIdOf(o)));
  const sendCount = selectedSoDocNos().length + selectedAssrRows.length + selectedDpRows.length;
  const openSendModal = (kind: SendMessageKind) => {
    const docs = new Set(selectedSoDocNos());
    const dp = isDpSendKind(kind) ? selectedDpRows : [];
    if (kind === 'assr_arrangement' || (ASSR_DATE_KINDS.has(kind) && docs.size === 0 && dp.length === 0)) {
      setSendKind('assr_arrangement'); setSendingRows(selectedAssrRows); return;
    }
    const assr = (kind === 'driver_info' || ASSR_DIRECT_KINDS.has(kind)) ? selectedAssrRows : [];
    if (docs.size === 0 && assr.length === 0 && dp.length === 0) return;
    setSendKind(kind);
    setSendingRows([...allOrders.filter((o) => o.row_type === 'so' && sel.has(rowIdOf(o))), ...dp, ...assr]);
  };

  /* Postpone sends with NO modal (owner 2026-10-15): the reason and the new
     date are the row's own Amend Reason + Delivery Date, so there is nothing to
     ask — the backend reads them per order and skips any missing either. Fire
     and report the summary; the send itself moves each sent order's status. */
  const sendMsg = useSendDeliveryMessages();
  const [postponing, setPostponing] = useState(false);
  /* Untick what went out; failed / skipped rows stay ticked to retry (HC-0197:
     a sent row that left a status-filtered view stayed ticked and counted). */
  const untickSent = (sentRows: PlanningOrder[]) => {
    const without = (p: ReadonlySet<string>, keys: string[]) => new Set([...p].filter((k) => !keys.includes(k)));
    setSel((p) => without(p, sentRows.map(rowIdOf)));
    setPostageSel((p) => without(p, sentRows.map((o) => o.so_doc_no)));
    if (sendKind === 'postage') void postage.refetch();
  };
  const sendPostponeDirect = async () => {
    const ticked = allOrders.filter((o) => o.row_type === 'so' && sel.has(rowIdOf(o)));
    if ((ticked.length === 0 && selectedAssrRows.length === 0) || postponing) return;
    const twoDates = docsOnTwoDates(ticked);
    const undatedDocs = new Set(ticked.filter(isUndatedBalance).map((o) => o.so_doc_no));
    const byPhone = new Map<string, PlanningOrder[]>();
    for (const o of ticked) {
      if (twoDates.has(o.so_doc_no) || isUndatedBalance(o)) continue;
      const key = phoneKey(o.phone) || o.so_doc_no;
      byPhone.set(key, [...(byPhone.get(key) ?? []), o]);
    }
    for (const o of selectedAssrRows) byPhone.set(o.so_doc_no, [o]);
    setPostponing(true);
    const res = await sendInChunks(sendMsg.mutateAsync, 'postpone', [...byPhone].map(([phone, rows]) => ({ phone, docNos: [...new Set(rows.map((o) => o.so_doc_no))], doIds: doIdsOfRows(rows) })));
    for (const docNo of twoDates) res.skipped.push({ docNo, reason: 'two_dates' });
    for (const docNo of undatedDocs) res.skipped.push({ docNo, reason: 'balance_no_date' });
    setPostponing(false);
    const sentDocs = new Set(res.sent.flatMap((s) => s.docNos));
    untickSent(allOrders.filter((o) => (o.row_type === 'so' || o.row_type === 'assr') && sentDocs.has(o.so_doc_no)));
    const notMoved = statusNotMovedNote(res.statusNotMoved);
    const failed = failedNote(res.failed);
    const parts: string[] = [];
    if (res.sent.length) parts.push(`Sent ${res.sent.length} message${res.sent.length === 1 ? '' : 's'} (${res.sent.reduce((n, g) => n + g.docNos.length, 0)} orders).`);
    if (failed) parts.push(failed);
    if (res.skipped.length) parts.push(`Skipped ${res.skipped.length}: ${res.skipped.map((sk) => `${sk.docNo} (${SKIP_LABEL[sk.reason] ?? sk.reason})`).join(', ')}.`);
    if (notMoved) parts.push(notMoved);
    void notify({
      title: res.failed.length ? 'Postpone finished with failures' : res.sent.length ? 'Postpone notice sent' : 'Nothing sent',
      body: parts.join(' ') || 'Nothing to send.',
      tone: res.failed.length || notMoved ? 'error' : 'info',
    });
  };

  /* Sync to Connect (owner 2026-11-02): push the selected orders' full field set
     into each customer's Connect contact so the chat panel shows the order's
     details — no WhatsApp sent. Fire and report, like Postpone. */
  const syncContacts = useSyncDeliveryContacts();
  const syncToConnectDirect = () => {
    const docNos = selectedSoDocNos();
    if (docNos.length === 0 || syncContacts.isPending) return;
    void syncContacts.mutate({ docNos }, {
      onSuccess: (res) => {
        const parts: string[] = [];
        if (res.synced.length) parts.push(`Synced ${res.synced.length} contact${res.synced.length === 1 ? '' : 's'} (${res.synced.reduce((n, g) => n + g.docNos.length, 0)} orders).`);
        if (res.failed.length) parts.push(`Failed ${res.failed.length}: ${res.failed.map((f) => `${f.phone} (${f.error})`).join('; ')}.`);
        if (res.skipped.length) parts.push(`Skipped ${res.skipped.length}: ${res.skipped.map((sk) => `${sk.docNo} (${SKIP_LABEL[sk.reason] ?? sk.reason})`).join(', ')}.`);
        void notify({
          title: res.failed.length ? 'Some contacts were not sent' : res.synced.length ? 'Contacts sent to Connect' : 'Nothing was sent',
          body: parts.join(' ') || 'Nothing to send.',
          tone: res.failed.length ? 'error' : 'info',
        });
        setSel(new Set());
      },
      onError: (err) => notify({ title: 'Sync failed', body: err instanceof Error ? err.message : 'Something went wrong.', tone: 'error' }),
    });
  };

  return (
    <div className="space-y-4">
      {notReadyChoice.dialog}
      {addressChecks && <AddressCheckListDialog created={addressChecks.created} rows={addressChecks.rows} onClose={() => setAddressChecks(null)} />}
      <PageHeader
        eyebrow="Delivery"
        title="Delivery Planning"
        description={onStockLocked ? POSTAGE_TAB_HELP : onPostageTab
          ? `${POSTAGE_TAB_HELP} Tick them and send Postage Confirm.${canConvertToDo ? ` ${CONVERT_HELP}` : ''}`
          : `${counts.ALL} in ${activeRegionLabel}.${postageOn ? ' Accessories-only SOs are in the Postage Planning tab.' : ''}`}
        primaryAction={
          <span style={{ display: 'inline-flex', flexWrap: 'wrap', maxWidth: '100%', gap: 'var(--space-2)' }}>
            {onStockLocked ? null : onPostageTab ? (
              <Button
                variant="primary"
                style={{ background: '#1D9E75', borderColor: '#1D9E75' }}
                disabled={postageTicked.length === 0}
                title={postageTicked.length === 0 ? 'Tick the orders to message first' : 'Ask the customers to confirm the postage address on WhatsApp'}
                onClick={() => { setSendKind('postage'); setSendingRows(postageTicked); }}
              >
                <MessageSquare size={16} strokeWidth={1.75} />
                Send Postage Confirm ({postageTicked.length})
              </Button>
            ) : (
            <div ref={sendMenuAnchorRef}>
              <Button
                variant="primary"
                style={{ background: '#1D9E75', borderColor: '#1D9E75' }}
                disabled={sendCount === 0}
                title={sendCount === 0 ? 'Tick the orders to message first' : 'Send a WhatsApp message to the selected customers'}
                onClick={() => { setSendMenuOpen((v) => !v); setOneTimeOpen(false); }}
              >
                <MessageSquare size={16} strokeWidth={1.75} />
                Send Message ({sendCount})
                <ChevronDown size={14} strokeWidth={1.75} />
              </Button>
              {/* Portalled: the pinned page header (z-20) traps an in-place menu, so the
                  table's sticky header and frozen columns painted over it (HC-0235). */}
              {sendMenuOpen && (
                <AnchoredMenu
                  anchorRef={sendMenuAnchorRef}
                  onClose={() => { setSendMenuOpen(false); setOneTimeOpen(false); }}
                  menuStyle={{
                    minWidth: 220,
                    /* Expanding "One Time Send Now" makes this 11 items tall — cap it to
                       the viewport and scroll, so the bottom entries (Postage / Delivery
                       Completed) can't fall off-screen (owner 2026-10-23). */
                    maxHeight: '70vh', overflowY: 'auto',
                    background: 'var(--hz-c-surface)', border: '1px solid var(--line)', borderRadius: 'var(--radius-md, 10px)',
                    boxShadow: '0 8px 28px rgba(34, 31, 32, 0.14)', padding: 4,
                  }}
                >
                  {(() => {
                    const idle = (k: SendMessageKind) =>
                      selectedSoDocNos().length === 0
                      && !(assrCapableKind(k) && selectedAssrRows.length > 0)
                      && !(isDpSendKind(k) && selectedDpRows.length > 0);
                    const leftOut = (k: SendMessageKind) => [
                      !assrCapableKind(k) && selectedAssrRows.length > 0 ? `${selectedAssrRows.length} ASSR` : '',
                      k !== 'assr_arrangement' && !isDpSendKind(k) && selectedDpRows.length > 0 ? `${selectedDpRows.length} DP order${selectedDpRows.length === 1 ? '' : 's'}` : '',
                    ].filter(Boolean).join(', ');
                    const renderKind = (
                      [k, label, hint]: readonly [SendMessageKind, string, string],
                      sub: boolean,
                    ) => (
                      <button
                        key={k}
                        type="button"
                        role="menuitem"
                        disabled={idle(k)}
                        title={idle(k) ? 'Not for the ticked rows - tick an SO row' : undefined}
                        onClick={() => { setSendMenuOpen(false); setOneTimeOpen(false); if (k === 'postpone') void sendPostponeDirect(); else openSendModal(k); }}
                        style={{ display: 'block', width: '100%', padding: sub ? '8px 10px 8px 24px' : '8px 10px', background: 'transparent', border: 'none', borderRadius: 8, cursor: idle(k) ? 'default' : 'pointer', textAlign: 'left', opacity: idle(k) ? 0.5 : 1 }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg, #f4f2ec)'; }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-13, 13px)', fontWeight: 600, color: 'var(--ink, #221f20)' }}>
                          <MessageSquare size={14} strokeWidth={1.75} /> {label}
                        </span>
                        <span style={{ display: 'block', marginLeft: 22, fontSize: 'var(--fs-12, 11px)', color: 'var(--c-muted, var(--hz-c-ink-muted))' }}>{!idle(k) && leftOut(k) ? `${hint}. Not included: ${leftOut(k)}` : hint}</span>
                      </button>
                    );
                    return (
                      <>
                        {selectedAssrRows.length > 0 && renderKind(['assr_arrangement', 'Service Arrangement', `${selectedAssrRows.length} ASSR job${selectedAssrRows.length === 1 ? '' : 's'}: date message (Confirm / Amend)`], false)}
                        {([
                          ['delivery', 'Send Now', 'Delivery-date message (Confirm / Amend)'],
                          ['amend', 'Amend Now', 'Amend / reschedule message (Confirm / Amend)'],
                        ] as const).map((it) => renderKind(it, false))}
                        {/* Sync to Connect (owner 2026-11-02): fill the customer's
                            Connect contact panel from the order — no message sent. */}
                        <button
                          type="button"
                          role="menuitem"
                          disabled={selectedSoDocNos().length === 0 || syncContacts.isPending}
                          onClick={() => { setSendMenuOpen(false); setOneTimeOpen(false); syncToConnectDirect(); }}
                          style={{ display: 'block', width: '100%', padding: '8px 10px', background: 'transparent', border: 'none', borderRadius: 8, cursor: selectedSoDocNos().length === 0 ? 'default' : 'pointer', textAlign: 'left', opacity: selectedSoDocNos().length === 0 ? 0.5 : 1 }}
                          onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg, #f4f2ec)'; }}
                          onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-13, 13px)', fontWeight: 600, color: 'var(--ink, #221f20)' }}>
                            <RefreshCw size={14} strokeWidth={1.75} /> Sync to Connect
                          </span>
                          <span style={{ display: 'block', marginLeft: 22, fontSize: 'var(--fs-12, 11px)', color: 'var(--c-muted, var(--hz-c-ink-muted))' }}>Fill the customer's Connect details from the order — no message sent</span>
                        </button>
                        {/* One Time Send Now (owner 2026-10-21): the ad-hoc sends
                            fold under one entry, opened on demand. */}
                        <button
                          type="button"
                          role="menuitem"
                          aria-expanded={oneTimeOpen}
                          onClick={() => setOneTimeOpen((v) => !v)}
                          style={{ display: 'block', width: '100%', padding: '8px 10px', background: 'transparent', border: 'none', borderRadius: 8, cursor: 'pointer', textAlign: 'left' }}
                          onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg, #f4f2ec)'; }}
                          onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-13, 13px)', fontWeight: 600, color: 'var(--ink, #221f20)' }}>
                            <MessageSquare size={14} strokeWidth={1.75} /> One Time Send Now
                            <ChevronDown size={13} strokeWidth={1.75} style={{ marginLeft: 'auto', transform: oneTimeOpen ? 'rotate(180deg)' : 'none' }} />
                          </span>
                          <span style={{ display: 'block', marginLeft: 22, fontSize: 'var(--fs-12, 11px)', color: 'var(--c-muted, var(--hz-c-ink-muted))' }}>Pick one: postpone, driver info, balance, reminders, thanks, East Malaysia</span>
                        </button>
                        {oneTimeOpen && ([
                          ['postpone', 'Postpone', 'Move the date - reads the order reason and new date'],
                          ['overdue_order', 'Overdue Order', 'Production delay - one-way heads-up, no new date'],
                          ['driver_info', 'Driver Info', 'Day-before: date, time, driver, lorry plate'],
                          ['balance_reminder', 'Balance Reminder', 'Outstanding balance + bank details (owing orders only)'],
                          ['reminder_1', 'Reminder 1', 'No reply yet - first nudge'],
                          ['reminder_2', 'Reminder 2', 'No reply yet - second nudge'],
                          ['reminder_3', 'Reminder 3', 'No reply yet - final nudge'],
                          ['delivery_completed', 'Delivery Completed', 'Thank-you after delivery'],
                          ['eastmy_prep', 'EM Prep Notice', 'East Malaysia - prep notice + confirm delivery details'],
                          ['eastmy_shipped', 'EM Shipped', 'East Malaysia - shipped; reads Consignment + ETA from the row'],
                          ['eastmy_arrived', 'EM Arrived', 'East Malaysia - arrived at EM port; reads warehouse arrival from the row'],
                        ] as const).map((it) => renderKind(it, true))}
                      </>
                    );
                  })()}
                </AnchoredMenu>
              )}
            </div>
            )}
            <Button variant="primary" onClick={() => setShowNewDp(true)}>
              <Plus size={16} strokeWidth={1.75} />
              New DP Order
            </Button>
            <Button variant="secondary" onClick={() => setPlanDate(addDays(todayIso(), 1))}>
              <Truck size={16} strokeWidth={1.75} />
              Next-day plan
            </Button>
            <Button variant="secondary" onClick={() => navigate('/scm/delivery-planning-regions')}>
              <MapPinned size={16} strokeWidth={1.75} />
              Manage regions
            </Button>
          </span>
        }
      />

      {!onPostageTab && <BoardLoadStatus updatedAt={bands.updatedAt} bands={bands} onRefresh={boardRefresh.refreshNow} />}
      <JobDetailPanel target={jobPanel} onClose={() => setJobPanel(null)} />
      {planDate && (
        <NextDayPlan date={planDate} onDate={setPlanDate} onClose={() => setPlanDate(null)}
          orders={fetchedOrders} loaded={bands.complete} failed={bands.failed != null} sched={sched} drivers={drivers} lorries={lorries} />
      )}
      {onPostageTab && (
        <>
          <DeliveryStateTabs active={activeState} counts={counts} postage={postageTab} onChange={setState} />
          {!onStockLocked && <RegionChips regionTabs={regionTabs} activeRegion={activeRegion} onRegionChange={setRegion} />}
          <PostagePlanningTab rows={postageRows} error={postage.error} onRetry={() => void postage.refetch()} ticked={postageSel} onTick={setPostageSel} canConvert={canConvertToDo} />
        </>
      )}
      {!onPostageTab && <DeliveryPlanningBoard
        orders={allOrders}
        dateSuggestions={dateSuggestions}
        emptyMessage={stillLoadingMessage(bands, 'No orders need delivering in this view.')}
        resetFilters={{ active: activeState !== 'ALL' || activeRegion !== 'ALL', onReset: resetView }}
        layoutPresets={DELIVERY_PLANNING_LAYOUT_PRESETS}
        viewBridge={publishViewHandle}
        viewsBar={<ViewsBar table="dg-delivery-planning-v2" page={viewFilters} />}
        onApplyLayoutPreset={(id) => {
          const region = LAYOUT_PRESET_REGION[id];
          if (region && regionKeys.has(region)) setRegion(region);
        }}
        defaultSort={orderSort}
        onRowReorder={(keys) => setRowOrder.mutate(mergeShownOrder(rowOrder ?? [], keys, new Set(fetchedOrders.map(rowIdOf))))}
        counts={counts}
        regionTabs={regionTabs}
        activeRegion={activeRegion}
        onRegionChange={setRegion}
        isLoading={isLoading}
        error={error}
        stateTabs={{ activeState, postage: postageTab, onStateChange: setState }}
        selectedKeys={sel}
        onToggle={(k) => setSel((p) => {
          const n = new Set(p);
          if (n.has(k)) n.delete(k); else n.add(k);
          return n;
        })}
        onToggleAll={(keys, allSel) => setSel((p) => {
          const n = new Set(p);
          if (allSel) { for (const k of keys) n.delete(k); }
          else { for (const k of keys) n.add(k); }
          return n;
        })}
        onClearSelection={() => setSel(new Set())}
        onRowsSaved={onRowsSaved}
        sched={sched}
        drivers={drivers}
        lorries={lorries}
        msgStatuses={msgStatuses}
        onRowClick={(o) => setJobPanel(panelTargetOf(o))}
        onRowDoubleClick={openRow}
        bulkExtras={
          <>
          <UntickAfterMenu prefs={untickPrefs} onChange={setUntickPrefs} />
          {/* The heavier actions (Schedule drawer, Transfer to Delivery Order)
             live in one "Actions" menu so the bulk bar is not a wall of buttons
             (owner 2026-10-15); the quick Set Status / Colour stay inline in the
             bar. Same dropdown pattern as Send Message above. */}
          <div style={{ position: 'relative' }}>
            <Button
              variant="secondary"
              disabled={sel.size === 0}
              onClick={() => setBulkMenuOpen((v) => !v)}
              title={sel.size === 0 ? 'Select one or more rows first' : 'Status, scheduling and delivery-order actions'}
            >
              Actions ({sel.size})
              <ChevronDown size={14} strokeWidth={1.75} />
            </Button>
            {bulkMenuOpen && (
              <>
                <div onClick={() => setBulkMenuOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
                <div
                  role="menu"
                  style={{
                    /* Opens UP: the bulk bar floats at the screen's bottom edge, and a
                       menu dropped below it showed only a sliver of Schedule (HC-0164). */
                    position: 'absolute', bottom: 'calc(100% + 4px)', right: 0, zIndex: 41, minWidth: 240,
                    maxHeight: '70vh', overflowY: 'auto',
                    background: 'var(--hz-c-surface)', border: '1px solid var(--line)', borderRadius: 'var(--radius-md, 10px)',
                    boxShadow: '0 8px 28px rgba(34, 31, 32, 0.14)', padding: 4,
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    disabled={settingStatus}
                    onClick={() => { setBulkMenuOpen(false); void setTickedStatus(TO_SEND_DRIVER_INFO); }}
                    title="Set the Delivery Message Status of every ticked row. No message is sent."
                    style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '8px 10px', background: 'transparent', border: 'none', borderRadius: 8, cursor: settingStatus ? 'default' : 'pointer', textAlign: 'left', fontSize: 'var(--fs-13, 13px)', fontWeight: 600, color: 'var(--ink, #221f20)', opacity: settingStatus ? 0.6 : 1 }}
                    onMouseEnter={(e) => { if (!settingStatus) e.currentTarget.style.background = 'var(--bg, #f4f2ec)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                  >
                    <MessageSquare size={14} strokeWidth={1.75} /> {settingStatus ? 'Setting status…' : `Set status: ${TO_SEND_DRIVER_INFO} (${sel.size})`}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={selectedSoDocNos().length === 0}
                    onClick={() => { setBulkMenuOpen(false); setScheduling(true); }}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '8px 10px', background: 'transparent', border: 'none', borderRadius: 8, cursor: selectedSoDocNos().length === 0 ? 'default' : 'pointer', textAlign: 'left', fontSize: 'var(--fs-13, 13px)', fontWeight: 600, color: 'var(--ink, #221f20)', opacity: selectedSoDocNos().length === 0 ? 0.5 : 1 }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg, #f4f2ec)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                  >
                    <CalendarClock size={14} strokeWidth={1.75} /> Schedule ({selectedSoDocNos().length})
                  </button>
                  <AcceptDatesItem accept={acceptDates} onPick={() => setBulkMenuOpen(false)} />
                  {canConvertToDo && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={convertSos.isPending}
                      onClick={() => { setBulkMenuOpen(false); void convertSelected(); }}
                      style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '8px 10px', background: 'transparent', border: 'none', borderRadius: 8, cursor: convertSos.isPending ? 'default' : 'pointer', textAlign: 'left', fontSize: 'var(--fs-13, 13px)', fontWeight: 600, color: 'var(--ink, #221f20)', opacity: convertSos.isPending ? 0.6 : 1 }}
                      onMouseEnter={(e) => { if (!convertSos.isPending) e.currentTarget.style.background = 'var(--bg, #f4f2ec)'; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                    >
                      <Truck size={14} strokeWidth={1.75} /> {convertSos.isPending ? 'Transferring…' : `Transfer ${sel.size} to Delivery Order`}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
          </>
        }
        contextMenu={(row) => {
          if (isProject(row)) return [];
          const mark = { label: 'Mark colour…', onClick: () => setColoringRow(row) };
          const crewHistory = { label: 'Crew history…', onClick: () => setCrewHistoryRow(row) };
          const rest = isDp(row)
            ? [
                ...(!row.dp_no ? [{ label: 'Schedule…', onClick: () => setSchedulingDp(row) }] : []),
                { label: 'Cancel job', onClick: () => void cancelDpRow(row) },
              ]
            : isAssr(row)
            ? [
                { label: 'Set job date…', onClick: () => setDatingAssr(row) },
                { label: `Add another ${assrJobKindLabel(row.job_kind)} trip`, onClick: () => addTripLikeRow(row) },
                { label: 'Send WhatsApp…', onClick: () => { setSendKind('assr_arrangement'); setSendingRows([row]); } },
                { divider: true },
                { label: 'Open Service Case', onClick: () => openRow(row) },
              ]
            : [
                /* Arrange before the goods are ready (owner 2026-10-26): the row
                   moves to Pending Schedule while its Stock column stays live. */
                ...(row.delivery_state === 'PENDING_DELIVERY' || row.delivery_state === 'OVERDUE'
                  ? [{ label: 'Move to Pending Schedule', onClick: () => moveState(row, 'PENDING_SCHEDULE') }]
                  : []),
                ...(row.delivery_state_override
                  ? [{ label: 'Back to Pending Delivery', onClick: () => moveState(row, null) }]
                  : []),
                { label: 'Edit HC fields…', onClick: () => setEditing(row) },
                { label: 'Send WhatsApp…', onClick: () => { setSendKind('delivery'); setSendingRows([row]); } },
                ...(canConvertToDo
                  ? [{ label: transferToLabel('do'), onClick: () => convertOne(row) }]
                  : []),
                { divider: true },
                { label: 'Open Sales Order', onClick: () => openRow(row) },
              ];
          return [mark, crewHistory, { divider: true }, ...rest];
        }}
      />}

      {(showNewDp || newTransferId) && (
        <NewDpOrderDrawer
          key={newTransferId ?? 'blank'}
          initialTransferId={newTransferId}
          onClose={() => {
            setShowNewDp(false);
            if (newTransferId) {
              const next = new URLSearchParams(params);
              next.delete('newTransfer');
              setParams(next, { replace: true });
            }
          }}
        />
      )}

      {schedulingDp && (
        <ScheduleDpOrderDrawer dpRow={schedulingDp} onClose={() => setSchedulingDp(null)} />
      )}

      {scheduling && (
        <ScheduleTripDrawer
          orders={selectedOrders}
          onClose={closeScheduling}
          onOpenTrips={() => navigate('/scm/trips')}
          onApplied={(saved) => { scheduledKeysRef.current = [...scheduledKeysRef.current, ...saved.map(rowIdOf)]; }}
        />
      )}

      {crewHistoryRow && (
        <CrewHistoryDrawer order={crewHistoryRow} onClose={() => setCrewHistoryRow(null)} />
      )}

      {datingAssr && (
        <SetJobDateDrawer order={datingAssr} onClose={() => setDatingAssr(null)} />
      )}

      {sendingRows && sendingRows.length > 0 && (
        <SendDeliveryMessageModal rows={sendingRows} kind={sendKind} onClose={() => setSendingRows(null)} onSent={untickSent} />
      )}

      {editing && (
        <DeliveryFieldsDrawer order={editing} onClose={() => setEditing(null)} />
      )}

      {coloringRow && (
        <RowColorModal
          rowKey={rowIdOf(coloringRow)}
          title={rowIdOf(coloringRow)}
          currentColour={(rowMarks?.get(rowIdOf(coloringRow)) as RowMarkColour | undefined) ?? null}
          onClose={() => setColoringRow(null)}
        />
      )}
    </div>
  );
};
