
export type DeliveryStatus = "queued" | "held" | "failed" | "delivered" | "bounced" | null;
export type DeliveryTone = "waiting" | "bad" | "good";

export function deliveryLabel(status: DeliveryStatus | undefined): string | null {
  if (status === "queued") return "Queued, retrying";
  if (status === "held") return "Waiting: email limit used up";
  if (status === "failed") return "Not delivered";
  if (status === "bounced") return "Bounced: check the address";
  if (status === "delivered") return "Delivered";
  return null;
}

export function deliveryTone(status: DeliveryStatus | undefined): DeliveryTone {
  if (status === "failed" || status === "bounced") return "bad";
  if (status === "delivered") return "good";
  return "waiting";
}

export function announceSent(
  toast: { success: (m: string) => void; warning: (m: string) => void },
  res: { queued?: boolean; limitReached?: boolean },
  sentText: string,
): void {
  if (res.limitReached) {
    toast.warning("Not sent yet: the company's email limit is used up. It goes out by itself when the limit starts again.");
    return;
  }
  toast.success(res.queued ? "Not sent yet. It is queued and will retry within 5 minutes." : sentText);
}
