
import type { AuditLabelDictionary } from '../../components/audit/audit-labels';

const ACTIONS: Record<string, string> = {
  CREATE:         'Created order',
  UPDATE_DETAILS: 'Updated details',
  /* Every fair move, named (owner 2026-10-19; backend scm/lib/fair-audit.ts). */
  UPDATE_FAIR:    'Fair changed',
  /* Finance's marks on the Event Commission report (owner 2026-11-12). */
  COMMISSION_MARK:   'Event commission marked',
  COMMISSION_UNMARK: 'Event commission mark taken away',
  COMMISSION_LINE_ADD:    'Event commission line added by Finance',
  COMMISSION_LINE_REMOVE: 'Event commission line taken away',
  /* Finance's mark on an order the Performance P&L leaves out (owner 2026-12-30). */
  OLD_ORDER_MARK:   'Marked as an old order',
  OLD_ORDER_UNMARK: 'Old order mark taken away',
  UPDATE_STATUS:  'Status changed',
  ADD_LINE:       'Added line',
  UPDATE_LINE:    'Updated line',
  DELETE_LINE:    'Removed line',
  ADD_PAYMENT:    'Added payment',
  UPDATE_PAYMENT: 'Edited payment',
  DELETE_PAYMENT: 'Removed payment',
};

const FIELDS: Record<string, string> = {
  debtorCode: 'Customer code', debtorName: 'Customer', agent: 'Agent',
  phone: 'Phone', email: 'Email', soDate: 'SO date', status: 'Status',
  eventCommission: 'Event commission',
  performance: 'Performance P&L',
  dsAllocated: 'DS number (dead stock)',
  paymentMethod: 'Payment method', depositSen: 'Deposit',
  processingDate: 'Processing date', customerSoNo: 'Ref No.',
  customerPo: 'Customer PO', customerState: 'State',
  customerDeliveryDate: 'Delivery Date', customerDeliverByDate: 'Deliver Before', city: 'City', postcode: 'Postcode',
  buildingType: 'Building type', address1: 'Address 1', address2: 'Address 2',
  address3: 'Address 3', address4: 'Address 4', note: 'Note',
  remark2: 'Remark 2', remark3: 'Remark 3', remark4: 'Remark 4',
  itemCode: 'Item', itemGroup: 'Group', description: 'Description',
  description2: 'Description 2', uom: 'UOM', qty: 'Qty',
  unitPriceSen: 'Unit price', discountSen: 'Discount',
  unitCostSen: 'Unit cost', lineCostSen: 'Line cost', noCostNeeded: 'No cost needed', totalSen: 'Line total',
  lineCount: 'Lines', localTotalSen: 'Total', cancelled: 'Cancelled',
  remark: 'Remark', salespersonId: 'Salesperson', customerType: 'Customer type',
  collaboratorStaffIds: 'Shared with',
  emergencyContactName: 'Emergency name', emergencyContactPhone: 'Emergency phone',
  emergencyContactRelationship: 'Emergency relationship',
  targetDate: 'Target date', branding: 'Branding', venue: 'Venue', venueId: 'Venue (master)',
  fair: 'Fair',
  /* A transfer moves the Fair Day with the fair (owner 2026-10-20). */
  fairDate: 'Fair Day',
  salesLocation: 'Sales location', ref: 'Ref No.', poDocNo: 'PO doc no',
  amendDateFromCustomer: 'Amend date (customer)', amendedDeliveryDate: 'Amended delivery date',
  amendReason: 'Amend reason', amendReasonFromCustomer: 'Amend reason (customer)', deliveryState: 'Delivery region',
  possessionDate: 'Possession date', houseType: 'House type',
  replacementDisposal: 'Replacement / disposal', referral: 'Referral',
  amountSen: 'Amount', paidAt: 'Paid on', method: 'Method',
  merchantProvider: 'Bank', installmentMonths: 'Installment months',
  onlineType: 'Online type', approvalCode: 'Approval code',
  stockStatus: 'Stock status', photoAdded: 'Photo added', photoRemoved: 'Photo removed',
  photosCleaned: 'Photos removed', tbcVariants: 'Variants updated', sofaBuild: 'Sofa build',
  pwpCode: 'PWP code', pwpRewardsReverted: 'PWP rewards reverted', pwpCodesDeleted: 'PWP codes deleted',
  slipKey: 'Payment proof',
};

export const SO_AUDIT_MONEY_FIELDS = new Set([
  'unitPriceSen', 'discountSen', 'totalSen', 'depositSen',
  'localTotalSen', 'unitCostSen', 'lineCostSen', 'amountSen',
]);

export const SO_AUDIT_LABELS: AuditLabelDictionary = {
  actions: ACTIONS,
  fields: FIELDS,
  moneyFields: SO_AUDIT_MONEY_FIELDS,
};
