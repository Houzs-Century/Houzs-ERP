import { lazy, Suspense, type ReactNode } from "react";
import { BACKDATE_DECIDER_PERMS } from "./vendor/scm/lib/payment-backdate-perms";
import { HR_PAGE_PERMS } from "./lib/hrPagePerms";
import { Routes, Route, Navigate, useParams, createRoutesFromChildren, matchRoutes } from "react-router-dom";
import { lazyPage, preloadElementChunks } from "./lib/lazyPage";
import { Layout } from "./components/Layout";
import { useAuth } from "./auth/AuthContext";
import { canUseAssistant } from "./auth/assistantAccess";
import { isSalesStaff, isDirectorUser, isSalesDirectorUser, isSalesNonDirector, canViewFairReport, hasAnyScmPageAccess } from "./auth/salesAccess";
import { capability, capabilitiesUnresolved } from "./auth/capabilities";
import { isScmFinanceArea, scmAreaEnforced } from "./auth/scmAreaEnforced";
import { PageGuard } from "./auth/PageGuard";
import { ROUTE_ALIASES } from "./lib/routeAliases";
import { AliasRedirect, FoldRedirect } from "./routing/AliasRedirect";
import { Forbidden } from "./pages/ForbiddenLazy";
import { GlobalSearchProvider } from "./components/GlobalSearch";
import { BrowserPushSink } from "./components/BrowserPushSink";
import { AnnouncementBanner } from "./components/AnnouncementBanner";
import { QuickActionsFAB } from "./components/QuickActionsFAB";
import { BackToTopFAB } from "./components/BackToTopFAB";
import { AssistantLauncher } from "./components/AssistantLauncher";
import { AssistantPanel } from "./components/AssistantPanel";
import { AssistantPanelProvider } from "./components/AssistantPanelContext";
import { BreadcrumbsProvider } from "./hooks/useBreadcrumbs";
import { PageSkeleton, RouteCrashBoundary } from "./components/RouteFallback";
import { isAndroidInstallable, isIosInstallable } from "./pwa";
import { LazySlot } from "./components/LazySlot";

const IosInstallGuide = lazy(() => import("./components/IosInstallGuide").then((m) => ({ default: m.IosInstallGuide })));
const AndroidInstallGuide = lazy(() => import("./components/AndroidInstallGuide").then((m) => ({ default: m.AndroidInstallGuide })));
import { LineGridNav } from "./components/LineGridNav";

const PendingTasksReminder = lazyPage(() =>
  import("./components/PendingTasksReminder").then((m) => ({ default: m.PendingTasksReminder })));
const TransferDeliveryNotice = lazyPage(() =>
  import("./components/TransferDeliveryNotice").then((m) => ({ default: m.TransferDeliveryNotice })));

const ServiceCases = lazyPage(() => import("./pages/ServiceCases").then((m) => ({ default: m.ServiceCases })));
const ServiceCaseDetail = lazyPage(() => import("./pages/ServiceCases").then((m) => ({ default: m.ServiceCaseDetail })));
const MyCases = lazyPage(() => import("./pages/MyCases").then((m) => ({ default: m.MyCases })));
const MyCaseDetail = lazyPage(() => import("./pages/MyCases").then((m) => ({ default: m.MyCaseDetail })));
const Projects = lazyPage(() => import("./pages/Projects").then((m) => ({ default: m.Projects })));
const ProjectDetail = lazyPage(() => import("./pages/Projects").then((m) => ({ default: m.ProjectDetail })));
const FairReportFill = lazyPage(() => import("./pages/FairReportFill").then((m) => ({ default: m.FairReportFill })));
const ScheduleReconcile = lazyPage(() => import("./pages/ScheduleReconcile").then((m) => ({ default: m.ScheduleReconcile })));
const SetupInvoiceFill = lazyPage(() => import("./pages/SetupInvoiceFill").then((m) => ({ default: m.SetupInvoiceFill })));
const Sales = lazyPage(() => import("./pages/Sales").then((m) => ({ default: m.Sales })));
const Profile = lazyPage(() => import("./pages/Profile").then((m) => ({ default: m.Profile })));
const Notifications = lazyPage(() => import("./pages/Notifications").then((m) => ({ default: m.Notifications })));
const Announcements = lazyPage(() => import("./pages/Announcements").then((m) => ({ default: m.Announcements })));
const ItSupport = lazyPage(() => import("./pages/ItSupport").then((m) => ({ default: m.ItSupport })));
const Meetings = lazyPage(() => import("./pages/Meetings").then((m) => ({ default: m.Meetings })));
const Settings = lazyPage(() => import("./pages/Settings").then((m) => ({ default: m.Settings })));
const PosAdmin = lazyPage(() => import("./pages/PosAdmin").then((m) => ({ default: m.PosAdmin })));
const Team = lazyPage(() => import("./pages/Team").then((m) => ({ default: m.Team })));
const SystemHealth = lazyPage(() => import("./pages/SystemHealth").then((m) => ({ default: m.SystemHealth })));
const AiUsage = lazyPage(() => import("./pages/AiUsage").then((m) => ({ default: m.AiUsage })));
const OcrDashboard = lazyPage(() => import("./pages/OcrDashboard").then((m) => ({ default: m.OcrDashboard })));
const AutoCountSync = lazyPage(() => import("./pages/AutoCountSync").then((m) => ({ default: m.AutoCountSync })));
const AiConnector = lazyPage(() => import("./pages/AiConnector").then((m) => ({ default: m.AiConnector })));
const VenturePortalFeed = lazyPage(() => import("./pages/VenturePortalFeed").then((m) => ({ default: m.VenturePortalFeed })));
const ChangeLog = lazyPage(() => import("./pages/ChangeLog").then((m) => ({ default: m.ChangeLog })));
const FleetHealth = lazyPage(() => import("./pages/fleet/FleetHealthDashboard").then((m) => ({ default: m.FleetHealth })));
const LorryRecord = lazyPage(() => import("./pages/LorryRecord").then((m) => ({ default: m.LorryRecord })));
const Agents = lazyPage(() => import("./pages/Agents").then((m) => ({ default: m.Agents })));
const Assistant = lazyPage(() => import("./pages/Assistant").then((m) => ({ default: m.Assistant })));
const MailInbox = lazyPage(() => import("./pages/MailCenter/Inbox").then((m) => ({ default: m.MailInbox })));
const MailThread = lazyPage(() => import("./pages/MailCenter/Thread").then((m) => ({ default: m.MailThread })));
const ScmSuppliersV2 = lazyPage(() => import("./pages/scm-v2/SuppliersV2Route"));
const Scm2990ShellChunk = lazyPage(() => import("./pages/scm-v2/Scm2990Shell"));
function Scm2990Shell({ children }: { children: ReactNode }) {
  preloadElementChunks(children);
  return <Scm2990ShellChunk>{children}</Scm2990ShellChunk>;
}
Scm2990Shell.preload = Scm2990ShellChunk.preload;
const ScmLogisticOverview = lazyPage(() => import("./pages/scm-v2/LogisticOverview").then((m) => ({ default: m.LogisticOverview })));
const ScmProcurementOverview = lazyPage(() => import("./pages/scm-v2/ProcurementOverview").then((m) => ({ default: m.ProcurementOverview })));
const ScmOrderCosts = lazyPage(() => import("./pages/scm-v2/OrderCostsPage").then((m) => ({ default: m.OrderCostsPage })));
const ScmPurchaseOrdersV2 = lazyPage(() => import("./pages/scm-v2/PurchaseOrdersListV2").then((m) => ({ default: m.PurchaseOrdersListV2 })));
const ScmPurchaseOrderNewV2 = lazyPage(() => import("./pages/scm-v2/PurchaseOrderNew").then((m) => ({ default: m.PurchaseOrderNew })));
const ScmPurchaseOrderFromSoV2 = lazyPage(() => import("./pages/scm-v2/PurchaseOrderFromSo").then((m) => ({ default: m.PurchaseOrderFromSo })));
const ScmPurchaseOrderDetailV2 = lazyPage(() => import("./pages/scm-v2/PurchaseOrderDetailV2").then((m) => ({ default: m.PurchaseOrderDetailV2 })));
const ScmMrpV2 = lazyPage(() => import("./pages/scm-v2/Mrp").then((m) => ({ default: m.Mrp })));
const ScmAccountingV2 = lazyPage(() => import("./pages/scm-v2/Accounting").then((m) => ({ default: m.Accounting })));
const ScmDailyBank = lazyPage(() => import("./pages/scm-v2/DailyBank").then((m) => ({ default: m.DailyBank })));
const ScmDailyBankCashbook = lazyPage(() => import("./pages/scm-v2/DailyBank").then((m) => ({ default: m.DailyBankCashbookPage })));
const ScmMerchantRecon = lazyPage(() => import("./pages/scm-v2/MerchantRecon").then((m) => ({ default: m.MerchantRecon })));
const ScmBankRecon = lazyPage(() => import("./pages/scm-v2/BankRecon").then((m) => ({ default: m.BankRecon })));
const ScmUnmatchedPayments = lazyPage(() => import("./pages/scm-v2/UnmatchedPayments").then((m) => ({ default: m.UnmatchedPayments })));
const ScmSettlementSetup = lazyPage(() => import("./pages/scm-v2/SettlementSetup").then((m) => ({ default: m.SettlementSetup })));
const ScmOutstandingV2 = lazyPage(() => import("./pages/scm-v2/Outstanding").then((m) => ({ default: m.Outstanding })));
const ScmUnbilledDeliveriesV2 = lazyPage(() => import("./pages/scm-v2/UnbilledDeliveriesV2").then((m) => ({ default: m.UnbilledDeliveriesV2 })));
const ScmFabricTrackingV2 = lazyPage(() => import("./pages/scm-v2/FabricTracking").then((m) => ({ default: m.FabricTracking })));
const ScmWarehousesV2 = lazyPage(() => import("./pages/scm-v2/Warehouses").then((m) => ({ default: m.Warehouses })));
const ScmWarehouseRacksV2 = lazyPage(() => import("./pages/scm-v2/WarehouseRacks").then((m) => ({ default: m.WarehouseRacks })));
const ScmCurrenciesV2 = lazyPage(() => import("./pages/scm-v2/Currencies").then((m) => ({ default: m.Currencies })));
const ScmProductsV2 = lazyPage(() => import("./pages/scm-v2/Products").then((m) => ({ default: m.Products })));
const ScmProductModelsV2 = lazyPage(() => import("./pages/scm-v2/ProductModels").then((m) => ({ default: m.ProductModels })));
const ScmProductModelDetailV2 = lazyPage(() => import("./pages/scm-v2/ProductModelDetail").then((m) => ({ default: m.ProductModelDetail })));
const ScmGoodsReceivedV2 = lazyPage(() => import("./pages/scm-v2/GoodsReceivedListV2").then((m) => ({ default: m.GoodsReceivedListV2 })));
const ScmGrnNewV2 = lazyPage(() => import("./pages/scm-v2/GrnNew").then((m) => ({ default: m.GrnNew })));
const ScmGrnFromPoV2 = lazyPage(() => import("./pages/scm-v2/GrnFromPo").then((m) => ({ default: m.GrnFromPo })));
const ScmGoodsReceivedDetailV2 = lazyPage(() => import("./pages/scm-v2/GoodsReceivedDetailV2").then((m) => ({ default: m.GoodsReceivedDetailV2 })));
const ScmPurchaseInvoicesV2 = lazyPage(() => import("./pages/scm-v2/PurchaseInvoicesListV2").then((m) => ({ default: m.PurchaseInvoicesListV2 })));
const ScmPurchaseInvoiceNewV2 = lazyPage(() => import("./pages/scm-v2/PurchaseInvoiceNew").then((m) => ({ default: m.PurchaseInvoiceNew })));
const ScmPurchaseInvoiceFromGrnV2 = lazyPage(() => import("./pages/scm-v2/PurchaseInvoiceFromGrn").then((m) => ({ default: m.PurchaseInvoiceFromGrn })));
const ScmPurchaseInvoiceFromPcReceive = lazyPage(() => import("./pages/scm-v2/PurchaseInvoiceFromPcReceive").then((m) => ({ default: m.PurchaseInvoiceFromPcReceive })));
const ScmPurchaseInvoiceDetailV2 = lazyPage(() => import("./pages/scm-v2/PurchaseInvoiceDetailV2").then((m) => ({ default: m.PurchaseInvoiceDetailV2 })));
const ScmPaymentVouchersV2 = lazyPage(() => import("./pages/scm-v2/PaymentVouchers").then((m) => ({ default: m.PaymentVouchers })));
const ScmPaymentVoucherNewV2 = lazyPage(() => import("./pages/scm-v2/PaymentVoucherNew").then((m) => ({ default: m.PaymentVoucherNew })));
const ScmPaymentVoucherScanV2 = lazyPage(() => import("./pages/scm-v2/PaymentVoucherScan").then((m) => ({ default: m.PaymentVoucherScan })));
const ScmChartOfAccountsV2 = lazyPage(() => import("./pages/scm-v2/ChartOfAccounts").then((m) => ({ default: m.ChartOfAccounts })));
const ScmOpeningBalanceV2 = lazyPage(() => import("./pages/scm-v2/OpeningBalance").then((m) => ({ default: m.OpeningBalance })));
const ScmOtherDebtorsV2 = lazyPage(() => import("./pages/scm-v2/OtherDebtors").then((m) => ({ default: m.OtherDebtors })));
const ScmReceiptsV2 = lazyPage(() => import("./pages/scm-v2/Receipts").then((m) => ({ default: m.Receipts })));
const ScmApInvoicesV2 = lazyPage(() => import("./pages/scm-v2/ApInvoices").then((m) => ({ default: m.ApInvoices })));
const ScmDuplicateSupplierBills = lazyPage(() => import("./pages/scm-v2/DuplicateSupplierBills").then((m) => ({ default: m.DuplicateSupplierBills })));
const ScmApBillPage = lazyPage(() => import("./pages/scm-v2/ApBillPage").then((m) => ({ default: m.ApBillPage })));
const ScmNotePage = lazyPage(() => import("./pages/scm-v2/NotePage").then((m) => ({ default: m.NotePage })));
const ScmArInvoicesV2 = lazyPage(() => import("./pages/scm-v2/ArInvoices").then((m) => ({ default: m.ArInvoices })));
const ScmDepositInvoiceDocV2 = lazyPage(() => import("./pages/scm-v2/money-in/DepositInvoiceDoc").then((m) => ({ default: m.DepositInvoiceDoc })));
const ScmDebtorBillDocV2 = lazyPage(() => import("./pages/scm-v2/money-in/DebtorBillDoc").then((m) => ({ default: m.DebtorBillDoc })));
const ScmSalesInvoiceDocV2 = lazyPage(() => import("./pages/scm-v2/money-in/SalesInvoiceDoc").then((m) => ({ default: m.SalesInvoiceDoc })));
const ScmOfficialReceiptDocV2 = lazyPage(() => import("./pages/scm-v2/money-in/OfficialReceiptDoc").then((m) => ({ default: m.OfficialReceiptDoc })));
const ScmDebtorReceiptDocV2 = lazyPage(() => import("./pages/scm-v2/money-in/DebtorReceiptDoc").then((m) => ({ default: m.DebtorReceiptDoc })));
const ScmSundryReceiptDocV2 = lazyPage(() => import("./pages/scm-v2/money-in/SundryReceiptDoc").then((m) => ({ default: m.SundryReceiptDoc })));
const ScmOtherDebtorDocV2 = lazyPage(() => import("./pages/scm-v2/money-in/OtherDebtorDoc").then((m) => ({ default: m.OtherDebtorDoc })));
const ScmPaymentRequestsV2 = lazyPage(() => import("./pages/scm-v2/PaymentRequests").then((m) => ({ default: m.PaymentRequests })));
const ScmProductRequestsV2 = lazyPage(() => import("./pages/scm-v2/ProductRequests").then((m) => ({ default: m.ProductRequests })));
const ScmOfficialDocsV2 = lazyPage(() => import("./pages/scm-v2/OfficialDocs").then((m) => ({ default: m.OfficialDocs })));
const ScmSupplierMaintenanceV2 = lazyPage(() => import("./pages/scm-v2/SupplierMaintenance").then((m) => ({ default: m.SupplierMaintenance })));
const ScmPaymentListingV2 = lazyPage(() => import("./pages/scm-v2/PaymentListing").then((m) => ({ default: m.PaymentListing })));
const ScmCreditNotesV2 = lazyPage(() => import("./pages/scm-v2/CreditNotes").then((m) => ({ default: m.CreditNotes })));
const ScmMoneyInNotesV2 = lazyPage(() => import("./pages/scm-v2/money-in/MoneyInNotes").then((m) => ({ default: m.MoneyInNotes })));
const ScmForecastPnlV2 = lazyPage(() => import("./pages/scm-v2/ForecastPnl").then((m) => ({ default: m.ForecastPnl })));
const ScmBoardReport = lazyPage(() => import("./pages/scm-v2/BoardReport").then((m) => ({ default: m.BoardReport })));
const ScmFinanceDashboardV2 = lazyPage(() => import("./pages/scm-v2/FinanceDashboard").then((m) => ({ default: m.FinanceDashboard })));
const ScmPaymentVoucherDetailV2 = lazyPage(() => import("./pages/scm-v2/PaymentVoucherDetail").then((m) => ({ default: m.PaymentVoucherDetail })));
const ScmStockAdjustmentsV2 = lazyPage(() => import("./pages/scm-v2/StockAdjustments").then((m) => ({ default: m.StockAdjustments })));
const ScmStockAdjustmentNewV2 = lazyPage(() => import("./pages/scm-v2/StockAdjustmentNew").then((m) => ({ default: m.StockAdjustmentNew })));
const ScmStockAdjustmentEditV2 = lazyPage(() => import("./pages/scm-v2/StockAdjustmentNew").then((m) => ({ default: m.StockAdjustmentEdit })));
const ScmStockAdjustmentDetailV2 = lazyPage(() => import("./pages/scm-v2/StockAdjustmentDetail").then((m) => ({ default: m.StockAdjustmentDetail })));
const ScmStockTransfersV2 = lazyPage(() => import("./pages/scm-v2/StockTransfersListV2").then((m) => ({ default: m.StockTransfersListV2 })));
const ScmStockTransferNewV2 = lazyPage(() => import("./pages/scm-v2/StockTransferNew").then((m) => ({ default: m.StockTransferNew })));
const ScmStockTransferDetailV2 = lazyPage(() => import("./pages/scm-v2/StockTransferDetail").then((m) => ({ default: m.StockTransferDetail })));
const ScmStockTakesV2 = lazyPage(() => import("./pages/scm-v2/StockTakesListV2").then((m) => ({ default: m.StockTakesListV2 })));
const ScmStockTakeNewV2 = lazyPage(() => import("./pages/scm-v2/StockTakeNew").then((m) => ({ default: m.StockTakeNew })));
const ScmStockTakeDetailV2 = lazyPage(() => import("./pages/scm-v2/StockTakeDetail").then((m) => ({ default: m.StockTakeDetail })));
const ScmStockTakeApprovalsV2 = lazyPage(() => import("./pages/scm-v2/StockTakeApprovals").then((m) => ({ default: m.StockTakeApprovals })));
const ScmHrCommission = lazyPage(() => import("./pages/scm-v2/HrCommission").then((m) => ({ default: m.HrCommission })));
const ScmHrSettings = lazyPage(() => import("./pages/scm-v2/HrSettings").then((m) => ({ default: m.HrSettings })));
// HR / Employees & Attendance (HC-0125), over /api/hr.
const HrEmployees = lazyPage(() => import("./pages/HrEmployees").then((m) => ({ default: m.HrEmployees })));
const MyRequests = lazyPage(() => import("./pages/MyRequests").then((m) => ({ default: m.MyRequests })));
const ScmPurchaseReturnsV2 = lazyPage(() => import("./pages/scm-v2/PurchaseReturnsListV2").then((m) => ({ default: m.PurchaseReturnsListV2 })));
const ScmPurchaseReturnNewV2 = lazyPage(() => import("./pages/scm-v2/PurchaseReturnNew").then((m) => ({ default: m.PurchaseReturnNew })));
const ScmPurchaseReturnDetailV2 = lazyPage(() => import("./pages/scm-v2/PurchaseReturnDetailV2").then((m) => ({ default: m.PurchaseReturnDetailV2 })));
const ScmInventoryV2 = lazyPage(() => import("./pages/scm-v2/Inventory").then((m) => ({ default: m.Inventory })));
const dsPages = () => import("./pages/scm-v2/ds/pages");
const ScmDeadExtraStock = lazyPage(() => dsPages().then((m) => ({ default: m.DeadExtraStock })));
const ScmDsDetail = lazyPage(() => dsPages().then((m) => ({ default: m.DsDetail })));
const ScmStockCardV2 = lazyPage(() => import("./pages/scm-v2/StockCard").then((m) => ({ default: m.StockCard })));
const ScmSupplierDetailV2 = lazyPage(() => import("./pages/scm-v2/SupplierDetail").then((m) => ({ default: m.SupplierDetail })));
const ScmDeliveryPlanningV2 = lazyPage(() => import("./pages/scm-v2/DeliveryPlanning").then((m) => ({ default: m.DeliveryPlanning })));
const ScmDeliveryPlanningDriverV2 = lazyPage(() => import("./pages/scm-v2/DeliveryPlanningDriver").then((m) => ({ default: m.DeliveryPlanningDriver })));
const ScmDpOrdersV2 = lazyPage(() => import("./pages/scm-v2/DpOrders").then((m) => ({ default: m.DpOrders })));
const ScmTrips = lazyPage(() => import("./pages/scm-v2/Trips").then((m) => ({ default: m.Trips })));
const ScmDeliveryPlanningRegionsV2 = lazyPage(() => import("./pages/scm-v2/DeliveryPlanningRegions").then((m) => ({ default: m.DeliveryPlanningRegions })));
const ScmDeliveryResidenceRulesV2 = lazyPage(() => import("./pages/scm-v2/DeliveryResidenceRules").then((m) => ({ default: m.DeliveryResidenceRules })));
const ScmDeliveryZonesV2 = lazyPage(() => import("./pages/scm-v2/DeliveryZones").then((m) => ({ default: m.DeliveryZones })));
const ScmDeliveryRateCardsV2 = lazyPage(() => import("./pages/scm-v2/DeliveryRateCards").then((m) => ({ default: m.DeliveryRateCards })));
const ScmAutoScheduleV2 = lazyPage(() => import("./pages/scm-v2/AutoSchedule").then((m) => ({ default: m.AutoSchedule })));
const ScmDriverLeaveV2 = lazyPage(() => import("./pages/scm-v2/DriverLeave").then((m) => ({ default: m.DriverLeave })));
const ScmThreePLCompaniesV2 = lazyPage(() => import("./pages/scm-v2/ThreePLCompanies").then((m) => ({ default: m.ThreePLCompanies })));
const ScmSavedLocationsV2 = lazyPage(() => import("./pages/scm-v2/SavedLocations").then((m) => ({ default: m.SavedLocations })));
const ScmFleetV2 = lazyPage(() => import("./pages/scm-v2/Fleet").then((m) => ({ default: m.Fleet })));
const ScmDeliveryMaintenanceV2 = lazyPage(() => import("./pages/scm-v2/DeliveryMaintenance").then((m) => ({ default: m.DeliveryMaintenance })));
const ScmFleetDayV2 = lazyPage(() => import("./pages/scm-v2/FleetDay").then((m) => ({ default: m.FleetDay })));
const ScmFleetRunSheetV2 = lazyPage(() => import("./pages/scm-v2/FleetRunSheet").then((m) => ({ default: m.FleetRunSheet })));
const Overview = lazyPage(() => import("./pages/Overview").then((m) => ({ default: m.Overview })));
const ScmHub = lazyPage(() => import("./pages/ScmHub").then((m) => ({ default: m.ScmHub })));
const ScmSubgroupHub = lazyPage(() => import("./pages/ScmSubgroupHub").then((m) => ({ default: m.ScmSubgroupHub })));
const FinanceTodoPage = lazyPage(() => import("./pages/scm-v2/finance/FinanceTodo").then((m) => ({ default: m.FinanceTodoPage })));
const FinanceTodoRulesPage = lazyPage(() => import("./pages/scm-v2/finance/FinanceTodoRules").then((m) => ({ default: m.FinanceTodoRulesPage })));
const FinanceDepositInvoiceSetup = lazyPage(() => import("./pages/scm-v2/finance/DepositInvoiceSetup").then((m) => ({ default: m.DepositInvoiceSetup })));
const ScmSalesOrdersV2 = lazyPage(() => import("./pages/scm-v2/MfgSalesOrdersListV2").then((m) => ({ default: m.MfgSalesOrdersListV2 })));
const ScmSalesOrderMaintenanceV2 = lazyPage(() => import("./pages/scm-v2/SalesOrderMaintenance").then((m) => ({ default: m.SalesOrderMaintenance })));
const ScmSalesOrderNewV2 = lazyPage(() => import("./pages/scm-v2/SalesOrderNew").then((m) => ({ default: m.SalesOrderNew })));
const ScmSalesOrderNewGuidedV2 = lazyPage(() => import("./pages/scm-v2/SalesOrderNewGuided").then((m) => ({ default: m.SalesOrderNewGuided })));
const ScmSalesOrderNewFromProductsV2 = lazyPage(() => import("./pages/scm-v2/SalesOrderNewFromProducts").then((m) => ({ default: m.SalesOrderNewFromProducts })));
const ScmCategoriesV2 = lazyPage(() => import("./pages/scm-v2/Categories").then((m) => ({ default: m.Categories })));
const ScmSoFromProductsV2 = lazyPage(() => import("./pages/scm-v2/SoFromProducts").then((m) => ({ default: m.SoFromProducts })));
const ScmSalesOrderDetailV2 = lazyPage(() => import("./pages/scm-v2/SalesOrderDetailV2").then((m) => ({ default: m.SalesOrderDetailV2 })));
const ScmAmendmentsV2 = lazyPage(() => import("./pages/scm-v2/Amendments").then((m) => ({ default: m.Amendments })));
const ScmAmendmentDetailV2 = lazyPage(() => import("./pages/scm-v2/AmendmentDetailV2").then((m) => ({ default: m.AmendmentDetailV2 })));
const ScmPoAmendmentsV2 = lazyPage(() => import("./pages/scm-v2/PoAmendments").then((m) => ({ default: m.PoAmendments })));
const ScmCancelRequestsV2 = lazyPage(() => import("./pages/scm-v2/CancelRequests").then((m) => ({ default: m.CancelRequests })));
const ScmPaymentBackdateRequestsV2 = lazyPage(() => import("./pages/scm-v2/PaymentBackdateRequests").then((m) => ({ default: m.PaymentBackdateRequests })));
const ScmFairPending = lazyPage(() => import("./pages/scm-v2/FairPending").then((m) => ({ default: m.FairPending })));
const ScmPoAmendmentDetailV2 = lazyPage(() => import("./pages/scm-v2/PoAmendmentDetailV2").then((m) => ({ default: m.PoAmendmentDetailV2 })));
const ScmSoDetailListingV2 = lazyPage(() => import("./pages/scm-v2/SalesOrderDetailListing").then((m) => ({ default: m.SalesOrderDetailListing })));
const ScmDoDetailListingV2 = lazyPage(() => import("./pages/scm-v2/DeliveryOrderDetailListing").then((m) => ({ default: m.DeliveryOrderDetailListing })));
const ScmSiDetailListingV2 = lazyPage(() => import("./pages/scm-v2/SalesInvoiceDetailListing").then((m) => ({ default: m.SalesInvoiceDetailListing })));
const ScmDrDetailListingV2 = lazyPage(() => import("./pages/scm-v2/DeliveryReturnDetailListing").then((m) => ({ default: m.DeliveryReturnDetailListing })));
const FairReportV2 = lazyPage(() => import("./pages/scm-v2/FairReport").then((m) => ({ default: m.FairReport })));
const ScmDeliveryOrdersV2 = lazyPage(() => import("./pages/scm-v2/MfgDeliveryOrdersListV2").then((m) => ({ default: m.MfgDeliveryOrdersListV2 })));
const ScmDeliveryOrderNewV2 = lazyPage(() => import("./pages/scm-v2/DeliveryOrderNewV2").then((m) => ({ default: m.DeliveryOrderNewV2 })));
const ScmDeliveryOrderFromSoV2 = lazyPage(() => import("./pages/scm-v2/DeliveryOrderFromSo").then((m) => ({ default: m.DeliveryOrderFromSo })));
const ScmDeliveryOrderDetailV2 = lazyPage(() => import("./pages/scm-v2/DeliveryOrderDetailV2").then((m) => ({ default: m.DeliveryOrderDetailV2 })));
const ScmDoLoadScan = lazyPage(() => import("./pages/scm-v2/DoLoadScan").then((m) => ({ default: m.DoLoadScan })));
const ScmDriverProblems = lazyPage(() => import("./pages/scm-v2/DriverProblems").then((m) => ({ default: m.DriverProblems })));
const ScmAwbScan = lazyPage(() => import("./pages/scm-v2/AwbScan").then((m) => ({ default: m.AwbScan })));
const ScmCourierShipment = lazyPage(() => import("./pages/scm-v2/CourierShipment").then((m) => ({ default: m.CourierShipment })));
const ScmDeliveryToInvoice = lazyPage(() => import("./pages/scm-v2/DeliveryProblemSettings").then((m) => ({ default: m.DeliveryProblemSettings })));
const ScmLoadingList = lazyPage(() => import("./pages/scm-v2/LoadingList").then((m) => ({ default: m.LoadingList })));
const ScmSalesInvoicesV2 = lazyPage(() => import("./pages/scm-v2/SalesInvoicesListV2").then((m) => ({ default: m.SalesInvoicesListV2 })));
const ScmSalesInvoiceNewV2 = lazyPage(() => import("./pages/scm-v2/SalesInvoiceNew").then((m) => ({ default: m.SalesInvoiceNew })));
const ScmSalesInvoiceFromDoV2 = lazyPage(() => import("./pages/scm-v2/SalesInvoiceFromDo").then((m) => ({ default: m.SalesInvoiceFromDo })));
const ScmSalesInvoiceDetailV2 = lazyPage(() => import("./pages/scm-v2/SalesInvoiceDetailV2").then((m) => ({ default: m.SalesInvoiceDetailV2 })));
const ScmDeliveryReturnsV2 = lazyPage(() => import("./pages/scm-v2/DeliveryReturnsListV2").then((m) => ({ default: m.DeliveryReturnsListV2 })));
const ScmDeliveryReturnNewV2 = lazyPage(() => import("./pages/scm-v2/DeliveryReturnNew").then((m) => ({ default: m.DeliveryReturnNew })));
const ScmDeliveryReturnFromDoV2 = lazyPage(() => import("./pages/scm-v2/DeliveryReturnFromDo").then((m) => ({ default: m.DeliveryReturnFromDo })));
const ScmDeliveryReturnDetailV2 = lazyPage(() => import("./pages/scm-v2/DeliveryReturnDetailV2").then((m) => ({ default: m.DeliveryReturnDetailV2 })));
const ScmConsignmentOrdersV2 = lazyPage(() => import("./pages/scm-v2/ConsignmentOrders").then((m) => ({ default: m.ConsignmentOrders })));
const ScmConsignmentOrderNewV2 = lazyPage(() => import("./pages/scm-v2/ConsignmentOrderNew").then((m) => ({ default: m.ConsignmentOrderNew })));
const ScmConsignmentOrderDetailV2 = lazyPage(() => import("./pages/scm-v2/ConsignmentOrderDetail").then((m) => ({ default: m.ConsignmentOrderDetail })));
const ScmConsignmentNotesV2 = lazyPage(() => import("./pages/scm-v2/ConsignmentNotes").then((m) => ({ default: m.ConsignmentNotes })));
const ScmConsignmentNoteNewV2 = lazyPage(() => import("./pages/scm-v2/ConsignmentNoteNew").then((m) => ({ default: m.ConsignmentNoteNew })));
const ScmConsignmentNoteFromOrderV2 = lazyPage(() => import("./pages/scm-v2/ConsignmentNoteFromOrder").then((m) => ({ default: m.ConsignmentNoteFromOrder })));
const ScmConsignmentNoteDetailV2 = lazyPage(() => import("./pages/scm-v2/ConsignmentNoteDetail").then((m) => ({ default: m.ConsignmentNoteDetail })));
const ScmConsignmentReturnsV2 = lazyPage(() => import("./pages/scm-v2/ConsignmentReturns").then((m) => ({ default: m.ConsignmentReturns })));
const ScmConsignmentReturnNewV2 = lazyPage(() => import("./pages/scm-v2/ConsignmentReturnNew").then((m) => ({ default: m.ConsignmentReturnNew })));
const ScmConsignmentReturnFromNoteV2 = lazyPage(() => import("./pages/scm-v2/ConsignmentReturnFromNote").then((m) => ({ default: m.ConsignmentReturnFromNote })));
const ScmConsignmentReturnDetailV2 = lazyPage(() => import("./pages/scm-v2/ConsignmentReturnDetail").then((m) => ({ default: m.ConsignmentReturnDetail })));
const ScmPurchaseConsignmentOrdersV2 = lazyPage(() => import("./pages/scm-v2/PurchaseConsignmentOrders").then((m) => ({ default: m.PurchaseConsignmentOrders })));
const ScmPurchaseConsignmentOrderNewV2 = lazyPage(() => import("./pages/scm-v2/PurchaseConsignmentOrderNew").then((m) => ({ default: m.PurchaseConsignmentOrderNew })));
const ScmPurchaseConsignmentOrderDetailV2 = lazyPage(() => import("./pages/scm-v2/PurchaseConsignmentOrderDetail").then((m) => ({ default: m.PurchaseConsignmentOrderDetail })));
const ScmPurchaseConsignmentReceivesV2 = lazyPage(() => import("./pages/scm-v2/PurchaseConsignmentReceives").then((m) => ({ default: m.PurchaseConsignmentReceives })));
const ScmPurchaseConsignmentReceiveNewV2 = lazyPage(() => import("./pages/scm-v2/PurchaseConsignmentReceiveNew").then((m) => ({ default: m.PurchaseConsignmentReceiveNew })));
const ScmPurchaseConsignmentReceiveFromOrderV2 = lazyPage(() => import("./pages/scm-v2/PurchaseConsignmentReceiveFromOrder").then((m) => ({ default: m.PurchaseConsignmentReceiveFromOrder })));
const ScmPurchaseConsignmentReceiveDetailV2 = lazyPage(() => import("./pages/scm-v2/PurchaseConsignmentReceiveDetail").then((m) => ({ default: m.PurchaseConsignmentReceiveDetail })));
const ScmPurchaseConsignmentReturnsV2 = lazyPage(() => import("./pages/scm-v2/PurchaseConsignmentReturns").then((m) => ({ default: m.PurchaseConsignmentReturns })));
const ScmPurchaseConsignmentReturnNewV2 = lazyPage(() => import("./pages/scm-v2/PurchaseConsignmentReturnNew").then((m) => ({ default: m.PurchaseConsignmentReturnNew })));
const ScmPurchaseConsignmentReturnFromReceiveV2 = lazyPage(() => import("./pages/scm-v2/PurchaseConsignmentReturnFromReceive").then((m) => ({ default: m.PurchaseConsignmentReturnFromReceive })));
const ScmPurchaseConsignmentReturnDetailV2 = lazyPage(() => import("./pages/scm-v2/PurchaseConsignmentReturnDetail").then((m) => ({ default: m.PurchaseConsignmentReturnDetail })));

/* Field crew get no Assistant at all (owner 2026-07-18: operation EXCEPT
   driver / helper / storekeeper). The route does not MOUNT for them — per the
   house rule that a gated feature is absent, not merely hidden. The backend 403s
   the endpoint independently; this is the UI half, not the control. */
function AssistantGuard({ children }: { children: React.ReactElement }) {
  const { user } = useAuth();
  if (!canUseAssistant(user)) return <Navigate to="/" replace />;
  return children;
}

/* /assr/:id — the EDITABLE board case detail (stage change, field edits, add
   item, archive, close). A non-director Sales rep is redirected to the
   read-only /my-cases/:id view instead: they may raise cases but not edit
   existing ones (owner 2026-07-23). The whole edit surface lives on this detail
   page, so redirecting it is the complete block — the board LIST stays reachable
   (that's their create path) but carries no inline edit. Ops + Sales Directors
   fall through to the editable detail unchanged. */
function SalesRepCaseDetailRoute() {
  const { user } = useAuth();
  const { id } = useParams();
  if (isSalesNonDirector(user) && id) {
    return <Navigate to={`/my-cases/${id}`} replace />;
  }
  return (
    <PageGuard page="service_cases" allowSales>
      <ServiceCaseDetail />
    </PageGuard>
  );
}

function Guard({
  perm,
  anyPerm,
  anyAccess,
  allowSalesDirector = false,
  allowSales = false,
  allowCapability,
  children,
}: {
  perm?: string;
  anyPerm?: string[];
  anyAccess?: string[];
  allowSalesDirector?: boolean;
  /** ADDITIVE: a Sales-department user (auth/salesAccess.isSalesStaff) passes —
   *  the same spelling as ScmGuard's and PageGuard's allowSales. Set on
   *  /scm/payment-requests (owner 2026-10-14): a salesperson reads the refund
   *  they asked for there; the server shows them their own requests only. */
  allowSales?: boolean;
  allowCapability?: string;
  children: React.ReactNode;
}) {
  const { can, pageAccess, user } = useAuth();
  if (allowSales && isSalesStaff(user)) return <>{children}</>;
  if (allowCapability && (user?.position_capabilities ?? []).includes(allowCapability)) return <>{children}</>;
  const permOk = perm ? can(perm) : false;
  const anyPermOk = anyPerm ? anyPerm.some((p) => can(p)) : false;
  const anyAccessOk = anyAccess
    ? anyAccess.some((k) => pageAccess(k) !== "none")
    : false;
  if (permOk || anyPermOk || anyAccessOk) return <>{children}</>;
  if (allowSalesDirector && isSalesDirectorUser(user)) return <>{children}</>;
  const label =
    perm ?? anyPerm?.join(" / ") ?? anyAccess?.join(" / ") ?? "access";
  return <Forbidden page={label} />;
}

function FinanceHome() {
  const { can, pageAccess, user } = useAuth();
  const works =
    (can("scm.access") && !scmAreaEnforced(user, "scm.finance.accounting")) ||
    pageAccess("scm.finance.accounting") !== "none";
  if (works) return <Scm2990Shell><FinanceTodoPage /></Scm2990Shell>;
  return <ScmGuard area="scm"><ScmSubgroupHub groupId="scm-finance" description="Accounting and outstanding receivables." /></ScmGuard>;
}

function ScmGuard({
  area,
  allowSales = false,
  allowDirector = false,
  allowCapability,
  allowSalesDirector = false,
  children,
}: {
  area: string;
  allowSales?: boolean;
  /* allowDirector (owner 2026-07-15) — a director (Sales Director / Super Admin /
   * Finance Manager) is let through even without the flat scm matrix row. Set on
   * the /scm HUB so the landing grid opens for directors, matching the sub-pages
   * that already carry allowSales; each card still enforces its own area key. */
  allowDirector?: boolean;
  allowCapability?: string;
  /** A Sales Director only (owner 2026-11-24: Procurement Overview); the backend guard's readBypass mirrors it. */
  allowSalesDirector?: boolean;
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  if (allowSales && isSalesStaff(user)) return <>{children}</>;
  if (allowSalesDirector && isSalesDirectorUser(user)) return <>{children}</>;
  if (allowDirector && isDirectorUser(user)) return <>{children}</>;
  if (allowCapability && (user?.position_capabilities ?? []).includes(allowCapability))
    return <>{children}</>;
  // SCM hub landing pages (area === "scm": /scm and the six sub-group hubs) are a
  // navigation INDEX, not a data surface — every tile is permission-filtered and
  // each real page still gates on its own area key. Admit any caller who holds ANY
  // scm.* page grant (mirrors the backend requireScmAccess umbrella), even without
  // the broad scm.access permission or a bare `scm` row: a Sales Director has
  // scm.sales=full but scm=none, so opens the hub and sees only their own modules
  // (owner 2026-07-20). Real pages stay individually gated, so this widens no data.
  if (area === "scm" && hasAnyScmPageAccess(user)) return <>{children}</>;
  if (isScmFinanceArea(area) && scmAreaEnforced(user, area)) {
    return <Guard anyAccess={[area]}>{children}</Guard>;
  }
  return (
    <Guard perm="scm.access" anyAccess={[area]}>
      {children}
    </Guard>
  );
}

function DeliveryReturnsGuard({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (isSalesStaff(user)) return <Forbidden page="scm.sales.returns" />;
  return <ScmGuard area="scm.sales.returns">{children}</ScmGuard>;
}

/**
 * SO Maintenance route guard — gated on the BACKEND's answer,
 * `scm.maintenance.open` (backend services/capabilities.ts, resolved once on
 * /auth/me). A refused caller is Forbidden BEFORE the page mounts, so none of
 * the maintenance data hooks fire (OFF, not hidden).
 *
 * WAS `isDirectorUser(user)`, a FRONTEND re-derivation, and it was the wrong
 * cohort. That predicate resolves {`*`, Super Admin, Sales Director, Finance
 * Manager}. Every write on the page passes houzs-perms.canWriteScmConfig, which
 * admits {`*`, flat-key holders, Procurement/Purchasing, Operation Manager,
 * Operation Executive, Logistic Admin, Super Admin}. The two agree on Super
 * Admin and `*` and disagree about everyone else — so the four positions the
 * owner ruled on 2026-07-18 must be able to DO master-data writes were bounced
 * to <Forbidden> at a door the API would have opened. Fixing the page's
 * read-only banner does not reach this: the banner lives inside a route those
 * positions never mounted.
 *
 * The capability is the union of the write tier and the director read-only tier,
 * so it is ADDITIVE — no one who could open this page before loses it, and the
 * owner's 2026-07-15 exclusion of non-director Sales still holds (the sales
 * cohort satisfies neither term). Pinned in backend/tests/capabilities.test.ts.
 *
 * Same capability drives the SO-list toolbar button (MfgSalesOrdersListV2
 * `canMaintain`) and both mobile sites (MobileApp's menu row + overlay), which
 * is the point: ONE logic layer, computed once, consumed by desktop and phone.
 */
function SoMaintenanceGuard({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (capabilitiesUnresolved(user)) {
    return (
      <Forbidden
        page="scm.sales.orders"
        reason="We couldn't load your permissions, so this page stayed shut. This is a system problem, not a change to your access — reload the page, and tell IT if it keeps happening."
      />
    );
  }
  if (!capability(user, "scm.maintenance.open")) return <Forbidden page="scm.sales.orders" />;
  return <>{children}</>;
}

/** Order costs in Procurement (owner 2026-12-18): Finance, or a role ticked Fill order costs. */
function OrderCostsGuard({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (capabilitiesUnresolved(user)) {
    return (
      <Forbidden
        page="scm.procurement"
        reason="We couldn't load your permissions, so this page stayed shut. This is a system problem, not a change to your access — reload the page, and tell IT if it keeps happening."
      />
    );
  }
  if (!capability(user, "scm.orderCosts.open")) return <Forbidden page="scm.procurement" />;
  return <>{children}</>;
}

function ItPagesGuard({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (capabilitiesUnresolved(user)) {
    return (
      <Forbidden
        page="it.view"
        reason="We couldn't load your permissions, so this page stayed shut. This is a system problem, not a change to your access — reload the page, and tell IT if it keeps happening."
      />
    );
  }
  if (!capability(user, "it.pages.view")) return <Forbidden page="it.view" />;
  return <>{children}</>;
}

function FairReportGuard({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (!canViewFairReport(user)) return <Forbidden page="reports.fair" />;
  return <>{children}</>;
}

export default function App() {
  return (
    <GlobalSearchProvider>
      <BreadcrumbsProvider>
      <BrowserPushSink />
      <AnnouncementBanner />
      <LazySlot resetKey="pending-reminder" fallback={null}><PendingTasksReminder /></LazySlot>
      <LazySlot resetKey="transfer-delivery-notice" fallback={null}><TransferDeliveryNotice shell="desktop" /></LazySlot>
      <QuickActionsFAB />
      <BackToTopFAB />
      <LineGridNav />
      <AssistantPanelProvider>
        <AssistantLauncher />
        <AssistantPanel />
      </AssistantPanelProvider>
      {isIosInstallable() && <LazySlot resetKey="ios-install-guide" fallback={null}><IosInstallGuide /></LazySlot>}
      {isAndroidInstallable() && <LazySlot resetKey="android-install-guide" fallback={null}><AndroidInstallGuide /></LazySlot>}
      <Layout>
        <StaffRoutes />
      </Layout>
      </BreadcrumbsProvider>
    </GlobalSearchProvider>
  );
}

export function StaffRoutes() {
  return (
    <RouteCrashBoundary>
      <Suspense fallback={<PageSkeleton />}>
        <Routes>{APP_ROUTES}</Routes>
      </Suspense>
    </RouteCrashBoundary>
  );
}

const APP_ROUTES = (
  <>
        <Route path="/" element={<Overview />} />
        <Route path="/overview" element={<Overview />} />
        <Route
          path="/assr"
          element={
            <PageGuard page="service_cases" allowSales>
              <ServiceCases />
            </PageGuard>
          }
        />
        <Route
          path="/assr/:id"
          element={
            /* allowSales, to match its three siblings (/assr, /my-cases,
               /my-cases/:id) and — the part that actually decides it — to match
               the API. The case-detail read is
               `app.get("/:id{[0-9]+}", requireServiceCaseAccess())`
               (routes/assr.ts), and requireServiceCaseAccess admits Sales via
               canAccessServiceCases → isSalesUser, with the rows still scoped to
               self+downline by assrVisibleUserIds. Without this word a Sales rep
               could open the case LIST, click a row, and hit <Forbidden> on a
               case the backend would have served them.

               A NON-director Sales rep, though, gets bounced to the READ-ONLY
               My Cases detail (below) BEFORE this editable board detail renders
               — owner 2026-07-23: "sales agent 不应该有 edit case 功能". Reps can
               still raise cases (the create panel + FAB stay open to them), but
               every existing case opens read-only. Ops + Sales Directors keep the
               editable board. */
            <SalesRepCaseDetailRoute />
          }
        />
        <Route
          path="/sales"
          element={
            <PageGuard page="sales">
              <Sales />
            </PageGuard>
          }
        />
        <Route
          path="/my-cases"
          element={
            <PageGuard page="service_cases" allowSales>
              <MyCases />
            </PageGuard>
          }
        />
        <Route
          path="/my-cases/:id"
          element={
            <PageGuard page="service_cases" allowSales>
              <>
                <MyCases />
                <MyCaseDetail />
              </>
            </PageGuard>
          }
        />
        <Route
          path="/projects"
          element={
            <PageGuard page="projects">
              <Projects />
            </PageGuard>
          }
        />
        <Route
          path="/projects/:id"
          element={
            <PageGuard page="projects.list">
              <ProjectDetail />
            </PageGuard>
          }
        />
        <Route
          path="/fair-report-fill"
          element={
            <PageGuard page="projects">
              <FairReportFill />
            </PageGuard>
          }
        />
        <Route
          path="/setup-invoice"
          element={
            <PageGuard page="projects">
              <SetupInvoiceFill />
            </PageGuard>
          }
        />
        <Route
          path="/schedule-reconcile"
          element={
            <PageGuard page="projects">
              <ScheduleReconcile />
            </PageGuard>
          }
        />
        <Route
          path="/settings"
          element={
            <PageGuard page="settings" minLevel="full" allowCapability="scm.courierSettings.open">
              <Settings />
            </PageGuard>
          }
        />
        <Route path="/pos-admin" element={<Guard anyPerm={["*", "pos.manage"]}><PosAdmin /></Guard>} />
        <Route path="/agents" element={<Guard anyPerm={["*"]}><Agents /></Guard>} />
        <Route path="/assistant" element={<AssistantGuard><Assistant /></AssistantGuard>} />
        <Route
          path="/system-health"
          element={
            <ItPagesGuard>
              <SystemHealth />
            </ItPagesGuard>
          }
        />
        <Route
          path="/ai-usage"
          element={
            <ItPagesGuard>
              <AiUsage />
            </ItPagesGuard>
          }
        />
        <Route
          path="/ocr"
          element={
            <ItPagesGuard>
              <OcrDashboard />
            </ItPagesGuard>
          }
        />
        <Route path="/ai-connector" element={<AiConnector />} />
        <Route
          path="/autocount-sync"
          element={
            <Guard anyPerm={["*", "scm.autocount.read", "settings.manage"]}>
              <AutoCountSync />
            </Guard>
          }
        />
        <Route
          path="/venture-portal-feed"
          element={
            <Guard anyPerm={["*", "scm.venture_portal.read", "settings.manage"]}>
              <VenturePortalFeed />
            </Guard>
          }
        />
        <Route
          path="/change-log"
          element={
            <Guard anyPerm={["*", "scm.changelog.read", "settings.manage"]}>
              <ChangeLog />
            </Guard>
          }
        />
        <Route
          path="/team"
          element={
            <PageGuard page="team" allowSalesDirector>
              <Team />
            </PageGuard>
          }
        />
        {/* ── Announcements — office-wide notices + read receipts. NO permission
            gate (owner restated 2026-07-21: announcements are readable by EVERY
            active user), so this is a bare route like / and /profile — the whole
            tree already sits inside <AuthGate>, which is the authentication the
            page needs. It used to be `<Guard perm="announcements.read">`, but
            that verb is the ADMIN list/composer permission an ordinary
            salesperson never holds, so the notice pop-up's "Read SOP" /
            "View details" button landed them on Forbidden. The mobile shell
            already showed the same screen to everyone; this closes the desktop
            half. Nothing leaks: GET /api/announcements audience-filters a
            non-manager caller to the live notices addressed to them (the same
            filter /banner has always run), and every write action on the page
            keys off `canWrite` = announcements.write / Sales Director, which the
            backend re-checks. ── */}
        <Route path="/announcements" element={<Announcements />} />
        <Route path="/it-support" element={<ItSupport />} />
        <Route path="/meetings" element={<Meetings />} />
        <Route path="/fleet-health" element={<Guard perm="fleet.read"><FleetHealth /></Guard>} />
        {/* One lorry's FULL record. The Fleet Health drawer is the quick look —
            "can I use this today" — and everything else lives here (owner
            2026-08-02: "要不然界面会显得非常乱"). Same fleet.read gate. */}
        <Route path="/fleet-health/:lorryId" element={<Guard perm="fleet.read"><LorryRecord /></Guard>} />
        <Route
          path="/mail-center"
          element={
            <Guard perm="mail_center.read">
              <MailInbox />
            </Guard>
          }
        />
        <Route
          path="/mail-center/:id"
          element={
            <Guard perm="mail_center.read">
              <MailThread />
            </Guard>
          }
        />
        <Route
          path="/scm/suppliers"
          element={
            <ScmGuard area="scm.procurement.suppliers">
              <ScmSuppliersV2 />
            </ScmGuard>
          }
        />
        <Route path="/scm/logistic-overview" element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmLogisticOverview embedded={false} /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/procurement-overview" element={<ScmGuard area="scm.procurement.po" allowSalesDirector><Scm2990Shell><ScmProcurementOverview embedded={false} /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/order-costs" element={<OrderCostsGuard><Scm2990Shell><ScmOrderCosts /></Scm2990Shell></OrderCostsGuard>} />
        <Route path="/scm/purchase-orders" element={<ScmGuard area="scm.procurement.po"><Scm2990Shell><ScmPurchaseOrdersV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-orders/new" element={<ScmGuard area="scm.procurement.po"><Scm2990Shell><ScmPurchaseOrderNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-orders/from-so" element={<ScmGuard area="scm.procurement.po"><Scm2990Shell><ScmPurchaseOrderFromSoV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-orders/:id" element={<ScmGuard area="scm.procurement.po"><Scm2990Shell><ScmPurchaseOrderDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/po-amendments" element={<ScmGuard area="scm.procurement.po"><Scm2990Shell><ScmPoAmendmentsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/po-amendments/:id" element={<ScmGuard area="scm.procurement.po"><Scm2990Shell><ScmPoAmendmentDetailV2 /></Scm2990Shell></ScmGuard>} />
        {/* Cancellation requests (owner 2026-09-08) — one inbox for both documents; a
            row's actions still hit the per-document routes behind their own area guards. */}
        <Route path="/scm/cancel-requests" element={<ScmGuard area="scm" allowDirector><Scm2990Shell><ScmCancelRequestsV2 /></Scm2990Shell></ScmGuard>} />
        {/* Admin only (owner 2026-09-30: 「只有 admin 可以看到 request」) — the key the
            endpoint asks; `*` covers Owner / IT Admin. */}
        <Route path="/scm/payment-backdate-requests" element={<Guard anyPerm={BACKDATE_DECIDER_PERMS}><Scm2990Shell><ScmPaymentBackdateRequestsV2 /></Scm2990Shell></Guard>} />
        {/* Fair links still to settle (owner 2026-09-13). Same guard as the SO
            list — deciding which exhibition a sale belongs to is a sales-order
            decision, and the row's own write goes through the SO routes. */}
        <Route path="/scm/fair-pending" element={<ScmGuard area="scm" allowDirector><Scm2990Shell><ScmFairPending /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/mrp" element={<ScmGuard area="scm.procurement.mrp"><Scm2990Shell><ScmMrpV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/accounting" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmAccountingV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/daily-bank" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmDailyBank /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/daily-bank-cashbook" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmDailyBankCashbook /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/merchant-recon" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmMerchantRecon /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/bank-recon" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmBankRecon /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/unmatched-payments" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmUnmatchedPayments /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/settlement-setup" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmSettlementSetup /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/outstanding" element={<ScmGuard area="scm.finance.outstanding"><Scm2990Shell><ScmOutstandingV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/unbilled-deliveries" element={<ScmGuard area="scm.finance.outstanding"><Scm2990Shell><ScmUnbilledDeliveriesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/currencies" element={<Guard anyPerm={["*", "scm.currency.manage"]}><Scm2990Shell><ScmCurrenciesV2 /></Scm2990Shell></Guard>} />
        <Route path="/scm/fabric-tracking" element={<ScmGuard area="scm.procurement.products"><Scm2990Shell><ScmFabricTrackingV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/loading-list" element={<ScmGuard area="scm.warehouse.inventory"><Scm2990Shell><ScmLoadingList /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/warehouses" element={<ScmGuard area="scm.warehouse.inventory"><Scm2990Shell><ScmWarehousesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/warehouses/racks" element={<ScmGuard area="scm.warehouse.inventory"><Scm2990Shell><ScmWarehouseRacksV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/products" element={<ScmGuard area="scm.procurement.products"><Scm2990Shell><ScmProductsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/categories" element={<ScmGuard area="scm.procurement.products"><Scm2990Shell><ScmCategoriesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/product-models" element={<ScmGuard area="scm.procurement.products"><Scm2990Shell><ScmProductModelsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/product-models/:id" element={<ScmGuard area="scm.procurement.products"><Scm2990Shell><ScmProductModelDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/grns" element={<ScmGuard area="scm.procurement.grn"><Scm2990Shell><ScmGoodsReceivedV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/grns/new" element={<ScmGuard area="scm.procurement.grn"><Scm2990Shell><ScmGrnNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/grns/from-po" element={<ScmGuard area="scm.procurement.grn"><Scm2990Shell><ScmGrnFromPoV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/grns/:id" element={<ScmGuard area="scm.procurement.grn"><Scm2990Shell><ScmGoodsReceivedDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-invoices" element={<ScmGuard area="scm.procurement.pi"><Scm2990Shell><ScmPurchaseInvoicesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-invoices/new" element={<ScmGuard area="scm.procurement.pi"><Scm2990Shell><ScmPurchaseInvoiceNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-invoices/from-grn" element={<ScmGuard area="scm.procurement.pi"><Scm2990Shell><ScmPurchaseInvoiceFromGrnV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-invoices/from-pc-receive" element={<ScmGuard area="scm.procurement.pi"><Scm2990Shell><ScmPurchaseInvoiceFromPcReceive /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-invoices/:id" element={<ScmGuard area="scm.procurement.pi"><Scm2990Shell><ScmPurchaseInvoiceDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/payment-vouchers" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmPaymentVouchersV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/payment-vouchers/new" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmPaymentVoucherNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/payment-vouchers/scan" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmPaymentVoucherScanV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/chart-of-accounts" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmChartOfAccountsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/opening-balance" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmOpeningBalanceV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/other-debtors" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmOtherDebtorsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/receipts" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmReceiptsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/official-receipts" element={<FoldRedirect to="/scm/receipts" add={{ kind: "official" }} />} />
        <Route path="/scm/receipts/official/:id" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmOfficialReceiptDocV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/receipts/debtor/:id" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmDebtorReceiptDocV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/receipts/sundry/:id" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmSundryReceiptDocV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/other-debtors/:id" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmOtherDebtorDocV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/ap-invoices" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmApInvoicesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/ar-invoices" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmArInvoicesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/ar-invoices/deposit/:id" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmDepositInvoiceDocV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/ar-invoices/bills/:id" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmDebtorBillDocV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/ar-invoices/sales/:id" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmSalesInvoiceDocV2 /></Scm2990Shell></ScmGuard>} />
        {/* 申请付款 (owner 2026-09-30): a flat-key door, not an SCM area — a sales PIC
            asking Finance to pay a bill holds no Finance area; Finance comes in on
            the voucher key. The server shows a requester their own requests only.
            Since 2026-10-14 (option A) Sales staff and anyone working Sales Orders
            come in too: the refund they ask for from an order is their request. */}
        <Route path="/scm/payment-requests" element={<Guard anyPerm={["*", "scm.payment_request.create", "scm.payment_voucher.create"]} anyAccess={["scm.sales.orders"]} allowSales><Scm2990Shell><ScmPaymentRequestsV2 /></Scm2990Shell></Guard>} />
        {/* Product request (owner 2026-10-06): Sales 都能提 (allowSales), the Purchaser
            批 (any scm.* grant, like the cancel-requests inbox) — the router shows a
            requester their own requests only. */}
        <Route path="/scm/product-requests" element={<ScmGuard area="scm" allowSales><Scm2990Shell><ScmProductRequestsV2 /></Scm2990Shell></ScmGuard>} />
        {/* 欠正式单 (owner 2026-10-01, item 3) — Finance's list of payments still owing the official invoice. */}
        <Route path="/scm/official-docs" element={<Guard anyPerm={["*", "scm.payment_voucher.create"]}><Scm2990Shell><ScmOfficialDocsV2 /></Scm2990Shell></Guard>} />
        {/* Supplier Maintenance (owner 2026-10-02) — Finance's own supplier list; same area as the AP Invoices it sits beside. */}
        <Route path="/scm/supplier-maintenance" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmSupplierMaintenanceV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/payment-listing" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmPaymentListingV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/ap-invoices/scan" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmPaymentVoucherScanV2 target="ap" /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/ap-invoices/duplicates" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmDuplicateSupplierBills /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/ap-invoices/:id" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmApBillPage /></Scm2990Shell></ScmGuard>} />
        {/* Credit and debit notes (owner 2026-09-12; docs/bugs/0827) — two pages since
            2026-10-28: Money in's customer & other-debtor notes, Money out's supplier
            notes. One page component; the key keeps each page's filters its own. */}
        <Route path="/scm/credit-notes" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmMoneyInNotesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/supplier-notes" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmCreditNotesV2 key="AP" side="AP" /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/credit-notes/:id" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmNotePage key="AR" side="AR" /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/supplier-notes/:id" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmNotePage key="AP" side="AP" /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/deposit-invoices" element={<FoldRedirect to="/scm/ar-invoices" add={{ kind: "deposit" }} />} />
        {/* The Forecast P&L (owner 2026-09-21): targets on the P&L's own tree; nothing posts. */}
        <Route path="/scm/forecast" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmForecastPnlV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/board-report" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmBoardReport /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/finance-dashboard" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmFinanceDashboardV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/payment-vouchers/:id" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><ScmPaymentVoucherDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/stock-adjustments" element={<ScmGuard area="scm.warehouse.adjustments"><Scm2990Shell><ScmStockAdjustmentsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/stock-adjustments/new" element={<ScmGuard area="scm.warehouse.adjustments"><Scm2990Shell><ScmStockAdjustmentNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/stock-adjustments/:id" element={<ScmGuard area="scm.warehouse.adjustments"><Scm2990Shell><ScmStockAdjustmentDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/stock-adjustments/:id/edit" element={<ScmGuard area="scm.warehouse.adjustments"><Scm2990Shell><ScmStockAdjustmentEditV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/stock-transfers" element={<ScmGuard area="scm.warehouse.transfers"><Scm2990Shell><ScmStockTransfersV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/stock-transfers/new" element={<ScmGuard area="scm.warehouse.transfers"><Scm2990Shell><ScmStockTransferNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/stock-transfers/:id" element={<ScmGuard area="scm.warehouse.transfers"><Scm2990Shell><ScmStockTransferDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/stock-takes" element={<ScmGuard area="scm.warehouse.stock_take"><Scm2990Shell><ScmStockTakesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/stock-takes/new" element={<ScmGuard area="scm.warehouse.stock_take"><Scm2990Shell><ScmStockTakeNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/stock-takes/:id" element={<ScmGuard area="scm.warehouse.stock_take"><Scm2990Shell><ScmStockTakeDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/stock-take-approvals" element={<Guard anyPerm={["*", "scm.stock_take.supervise"]}><Scm2990Shell><ScmStockTakeApprovalsV2 /></Scm2990Shell></Guard>} />
        <Route path="/scm/hr/commission" element={<Guard anyPerm={["*", "scm.hr.read", "scm.hr.manage"]}><Scm2990Shell><ScmHrCommission /></Scm2990Shell></Guard>} />
        <Route path="/scm/hr/settings" element={<Guard anyPerm={["*", "scm.hr.manage"]}><Scm2990Shell><ScmHrSettings /></Scm2990Shell></Guard>} />
        <Route path="/hr/employees" element={<Guard anyPerm={HR_PAGE_PERMS}><HrEmployees /></Guard>} />
        <Route path="/my-requests" element={<MyRequests />} />
        <Route path="/scm/purchase-returns" element={<ScmGuard area="scm.procurement.pr"><Scm2990Shell><ScmPurchaseReturnsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-returns/new" element={<ScmGuard area="scm.procurement.pr"><Scm2990Shell><ScmPurchaseReturnNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-returns/:id" element={<ScmGuard area="scm.procurement.pr"><Scm2990Shell><ScmPurchaseReturnDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/inventory" element={<ScmGuard area="scm.warehouse.inventory"><Scm2990Shell><ScmInventoryV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/dead-stock" element={<ScmGuard area="scm.warehouse.inventory"><Scm2990Shell><ScmDeadExtraStock /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/ds/:dsNo" element={<ScmGuard area="scm.warehouse.inventory"><Scm2990Shell><ScmDsDetail /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/inventory/stock-card/:itemCode" element={<ScmGuard area="scm.warehouse.inventory"><Scm2990Shell><ScmStockCardV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/suppliers/:id" element={<ScmGuard area="scm.procurement.suppliers"><Scm2990Shell><ScmSupplierDetailV2 /></Scm2990Shell></ScmGuard>} />
        {/* /scm/drivers is RETIRED (owner 2026-07-17: "fleet 里面也是有 driver，
            所以我都不需要多一个 driver"). Its page is now the Drivers section of
            /scm/fleet, which carries the same scm.transportation.drivers gate.
            Route deliberately NOT mounted — "off, not hide": no nav entry, no
            route, no prefetch, so nothing mounts and no query fires. Do not
            re-add this route. */}
        <Route path="/scm/delivery-planning"         element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmDeliveryPlanningV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/delivery-planning-driver"  element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmDeliveryPlanningDriverV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/dp-orders"                 element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmDpOrdersV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/trips"                     element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmTrips /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/delivery-planning-regions" element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmDeliveryPlanningRegionsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/delivery-residence-rules"  element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmDeliveryResidenceRulesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/delivery-zones"            element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmDeliveryZonesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/delivery-rate-cards"       element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmDeliveryRateCardsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/auto-schedule"             element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmAutoScheduleV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/driver-leave"              element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmDriverLeaveV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/threepl-companies"         element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmThreePLCompaniesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/saved-locations"            element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmSavedLocationsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/fleet"                     element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmFleetV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/delivery-maintenance"      element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmDeliveryMaintenanceV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/lorry-capacity"            element={<Navigate to="/scm/logistic-overview?view=capacity" replace />} />
        <Route path="/scm/lorry-live-map"            element={<Navigate to="/scm/delivery-maintenance?tab=live-map" replace />} />
        <Route path="/scm/fleet-day"                 element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmFleetDayV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/fleet-run-sheet"           element={<ScmGuard area="scm.transportation.drivers"><Scm2990Shell><ScmFleetRunSheetV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm" element={<ScmGuard area="scm" allowDirector><ScmHub /></ScmGuard>} />
        <Route path="/scm/sales-order"    element={<ScmGuard area="scm"><ScmSubgroupHub groupId="scm-sales"          description="Pick a section — sales orders, delivery orders, invoices or returns." /></ScmGuard>} />
        <Route path="/scm/consignment"    element={<ScmGuard area="scm"><ScmSubgroupHub groupId="scm-consignment"    description="Consignment flow — orders, notes, returns and their purchase-side counterparts." /></ScmGuard>} />
        <Route path="/scm/procurement"    element={<ScmGuard area="scm"><ScmSubgroupHub groupId="scm-procurement"    description="Procurement flow — products, suppliers, MRP, POs, receipts, invoices and returns." /></ScmGuard>} />
        <Route path="/scm/transportation" element={<ScmGuard area="scm"><ScmSubgroupHub groupId="scm-transportation" description="Delivery planning, fleet, lorry capacity, drivers and regions." /></ScmGuard>} />
        <Route path="/scm/warehouse"      element={<ScmGuard area="scm"><ScmSubgroupHub groupId="scm-warehouse"      description="Warehouses, inventory, adjustments, transfers and stock take." /></ScmGuard>} />
        <Route path="/scm/finance"        element={<FinanceHome />} />
        <Route path="/scm/finance/rules" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><FinanceTodoRulesPage /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/finance/deposit-invoices" element={<ScmGuard area="scm.finance.accounting"><Scm2990Shell><FinanceDepositInvoiceSetup /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/sales-orders" element={<ScmGuard area="scm.sales.orders" allowSales><Scm2990Shell><ScmSalesOrdersV2 /></Scm2990Shell></ScmGuard>} />
        {/* SO amendment / revision queue (Phase 1-C). Sales-Orders-area surface —
            same ScmGuard + allowSales as the Sales Orders list, so a salesperson
            reaches their own amendments (Owner 2026-07-16); the backend scopes the
            list/detail to their own+downline SOs. Directors / office / `*` and any
            amendment-perm holder pass via the area key. */}
        <Route path="/scm/amendments" element={<ScmGuard area="scm.sales.orders" allowSales><Scm2990Shell><ScmAmendmentsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/amendments/:id" element={<ScmGuard area="scm.sales.orders" allowSales><Scm2990Shell><ScmAmendmentDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/sales-orders/maintenance" element={<SoMaintenanceGuard><Scm2990Shell><ScmSalesOrderMaintenanceV2 /></Scm2990Shell></SoMaintenanceGuard>} />
        <Route path="/scm/sales-orders/new" element={<ScmGuard area="scm.sales.orders" allowSales><Scm2990Shell><ScmSalesOrderNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/sales-orders/new/guided" element={<ScmGuard area="scm.sales.orders" allowSales><Scm2990Shell><ScmSalesOrderNewGuidedV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/sales-orders/new/from-products" element={<ScmGuard area="scm.sales.orders" allowSales><Scm2990Shell><ScmSalesOrderNewFromProductsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/sales-orders/generate" element={<ScmGuard area="scm.sales.orders" allowSales><Scm2990Shell><ScmSoFromProductsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/sales-orders/:docNo" element={<ScmGuard area="scm.sales.orders" allowSales><Scm2990Shell><ScmSalesOrderDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/reports/sales-order-detail-listing" element={<ScmGuard area="scm.sales.orders"><Scm2990Shell><ScmSoDetailListingV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/reports/delivery-order-detail-listing" element={<ScmGuard area="scm.sales.delivery"><Scm2990Shell><ScmDoDetailListingV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/reports/sales-invoice-detail-listing" element={<ScmGuard area="scm.sales.invoices"><Scm2990Shell><ScmSiDetailListingV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/reports/delivery-return-detail-listing" element={<DeliveryReturnsGuard><Scm2990Shell><ScmDrDetailListingV2 /></Scm2990Shell></DeliveryReturnsGuard>} />
        <Route path="/reports/fair-report" element={<FairReportGuard><Scm2990Shell><FairReportV2 /></Scm2990Shell></FairReportGuard>} />
        <Route path="/scm/delivery-orders" element={<ScmGuard area="scm.sales.delivery" allowSales><Scm2990Shell><ScmDeliveryOrdersV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/delivery-orders/new" element={<ScmGuard area="scm.sales.delivery"><Scm2990Shell><ScmDeliveryOrderNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/delivery-orders/from-so" element={<ScmGuard area="scm.sales.delivery"><Scm2990Shell><ScmDeliveryOrderFromSoV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/delivery-orders/:id" element={<ScmGuard area="scm.sales.delivery" allowSales><Scm2990Shell><ScmDeliveryOrderDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/do-load" element={<ScmGuard area="scm.sales.delivery" allowSales allowCapability="scm.do.load"><Scm2990Shell><ScmDoLoadScan /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/driver-problems" element={<ScmGuard area="scm.sales.delivery" allowCapability="scm.do.problems"><Scm2990Shell><ScmDriverProblems /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/awb-scan" element={<Scm2990Shell><ScmAwbScan /></Scm2990Shell>} />
        <Route path="/scm/courier-shipment" element={<ScmGuard area="scm.sales.delivery"><Scm2990Shell><ScmCourierShipment /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/delivery-to-invoice" element={<Guard anyPerm={["scm.access", "scm.payment_voucher.post"]} anyAccess={["scm.sales.delivery"]} allowCapability="scm.do.problems"><Scm2990Shell><ScmDeliveryToInvoice /></Scm2990Shell></Guard>} />
        <Route path="/scm/sales-invoices" element={<ScmGuard area="scm.sales.invoices" allowSales><Scm2990Shell><ScmSalesInvoicesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/sales-invoices/new" element={<ScmGuard area="scm.sales.invoices"><Scm2990Shell><ScmSalesInvoiceNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/sales-invoices/from-do" element={<ScmGuard area="scm.sales.invoices"><Scm2990Shell><ScmSalesInvoiceFromDoV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/sales-invoices/:id" element={<ScmGuard area="scm.sales.invoices" allowSales><Scm2990Shell><ScmSalesInvoiceDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/delivery-returns" element={<DeliveryReturnsGuard><Scm2990Shell><ScmDeliveryReturnsV2 /></Scm2990Shell></DeliveryReturnsGuard>} />
        <Route path="/scm/delivery-returns/new" element={<DeliveryReturnsGuard><Scm2990Shell><ScmDeliveryReturnNewV2 /></Scm2990Shell></DeliveryReturnsGuard>} />
        <Route path="/scm/delivery-returns/from-do" element={<DeliveryReturnsGuard><Scm2990Shell><ScmDeliveryReturnFromDoV2 /></Scm2990Shell></DeliveryReturnsGuard>} />
        <Route path="/scm/delivery-returns/:id" element={<DeliveryReturnsGuard><Scm2990Shell><ScmDeliveryReturnDetailV2 /></Scm2990Shell></DeliveryReturnsGuard>} />
        <Route path="/scm/consignment-orders" element={<ScmGuard area="scm.consignment.orders"><Scm2990Shell><ScmConsignmentOrdersV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/consignment-orders/new" element={<ScmGuard area="scm.consignment.orders"><Scm2990Shell><ScmConsignmentOrderNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/consignment-orders/:docNo" element={<ScmGuard area="scm.consignment.orders"><Scm2990Shell><ScmConsignmentOrderDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/consignment-notes" element={<ScmGuard area="scm.consignment.notes"><Scm2990Shell><ScmConsignmentNotesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/consignment-notes/new" element={<ScmGuard area="scm.consignment.notes"><Scm2990Shell><ScmConsignmentNoteNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/consignment-notes/from-order" element={<ScmGuard area="scm.consignment.notes"><Scm2990Shell><ScmConsignmentNoteFromOrderV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/consignment-notes/:id" element={<ScmGuard area="scm.consignment.notes"><Scm2990Shell><ScmConsignmentNoteDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/consignment-returns" element={<ScmGuard area="scm.consignment.returns"><Scm2990Shell><ScmConsignmentReturnsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/consignment-returns/new" element={<ScmGuard area="scm.consignment.returns"><Scm2990Shell><ScmConsignmentReturnNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/consignment-returns/from-note" element={<ScmGuard area="scm.consignment.returns"><Scm2990Shell><ScmConsignmentReturnFromNoteV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/consignment-returns/:id" element={<ScmGuard area="scm.consignment.returns"><Scm2990Shell><ScmConsignmentReturnDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-consignment-orders" element={<ScmGuard area="scm.consignment.po_orders"><Scm2990Shell><ScmPurchaseConsignmentOrdersV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-consignment-orders/new" element={<ScmGuard area="scm.consignment.po_orders"><Scm2990Shell><ScmPurchaseConsignmentOrderNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-consignment-orders/:id" element={<ScmGuard area="scm.consignment.po_orders"><Scm2990Shell><ScmPurchaseConsignmentOrderDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-consignment-receives" element={<ScmGuard area="scm.consignment.po_receives"><Scm2990Shell><ScmPurchaseConsignmentReceivesV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-consignment-receives/new" element={<ScmGuard area="scm.consignment.po_receives"><Scm2990Shell><ScmPurchaseConsignmentReceiveNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-consignment-receives/from-pc-order" element={<ScmGuard area="scm.consignment.po_receives"><Scm2990Shell><ScmPurchaseConsignmentReceiveFromOrderV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-consignment-receives/:id" element={<ScmGuard area="scm.consignment.po_receives"><Scm2990Shell><ScmPurchaseConsignmentReceiveDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-consignment-returns" element={<ScmGuard area="scm.consignment.po_returns"><Scm2990Shell><ScmPurchaseConsignmentReturnsV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-consignment-returns/new" element={<ScmGuard area="scm.consignment.po_returns"><Scm2990Shell><ScmPurchaseConsignmentReturnNewV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-consignment-returns/from-receive" element={<ScmGuard area="scm.consignment.po_returns"><Scm2990Shell><ScmPurchaseConsignmentReturnFromReceiveV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/purchase-consignment-returns/:id" element={<ScmGuard area="scm.consignment.po_returns"><Scm2990Shell><ScmPurchaseConsignmentReturnDetailV2 /></Scm2990Shell></ScmGuard>} />
        <Route path="/scm/maintenance" element={<ScmGuard area="scm.procurement.products"><Scm2990Shell><ScmProductsV2 /></Scm2990Shell></ScmGuard>} />
        <Route
          path="/notifications"
          element={
            <Guard perm="projects.read">
              <Notifications />
            </Guard>
          }
        />
        <Route
          path="/roles"
          element={<Navigate to="/team?tab=roles" replace />}
        />
        <Route path="/profile" element={<Profile />} />
        {/* URL standardisation, step 1 (owner 2026-07 "整個讓系統更加
            standardise"): make reasonable-but-wrong path guesses resolve
            instead of 404-ing — chiefly a missing or spurious `/scm` prefix.
            Purely additive: nothing is renamed or removed, and each alias
            grants no access of its own since the destination route's guard
            still runs. See lib/routeAliases.ts for why no path is renamed. */}
        {ROUTE_ALIASES.map((a) => (
          <Route key={a.from} path={a.from} element={<AliasRedirect to={a.to} />} />
        ))}
        <Route path="*" element={<Forbidden kind="not-found" />} />
  </>
);

let routeObjects: ReturnType<typeof createRoutesFromChildren> | null = null;

/**
 * Start downloading the chunks the route at `pathname` will render: the page,
 * and the SCM shell around it. Called once at boot for a signed-in desktop
 * session so the landing page loads IN PARALLEL with /api/auth/me instead of
 * after it. One route only, never a list (Hookka: warming every route on boot
 * starved the page the user was actually opening). Pure head start: a miss, a
 * guard that refuses, or a failed fetch changes nothing about what renders.
 */
export function preloadRouteChunks(pathname: string): void {
  try {
    routeObjects ??= createRoutesFromChildren(APP_ROUTES);
    for (const match of matchRoutes(routeObjects, pathname) ?? []) {
      preloadElementChunks(match.route.element);
    }
  } catch {
  }
}
