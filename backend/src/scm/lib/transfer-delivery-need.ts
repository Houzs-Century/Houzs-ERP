import {
  hasPositionCapability,
  type PositionCapabilityCaller,
} from '../../services/positionCapabilities';

export const TRANSFER_ARRANGE_CAPABILITY = 'scm.transfer.arrange_delivery';

export const TRANSFER_ARRANGE_REFUSAL = {
  error: 'capability_required',
  message: 'This needs the Arrange transfer delivery permission.',
} as const;

/** May this caller be told that a transfer needs a lorry, and clear that notice? Owner 2026-12-14: the Logistic Admin position. */
export function canArrangeTransferDelivery(caller: PositionCapabilityCaller | null | undefined): boolean {
  return hasPositionCapability(caller, TRANSFER_ARRANGE_CAPABILITY);
}

/** The poster's answer to "Needs lorry": true, false, or null when the client did not say. */
export function needsDeliveryInput(raw: unknown): boolean | null {
  return typeof raw === 'boolean' ? raw : null;
}
