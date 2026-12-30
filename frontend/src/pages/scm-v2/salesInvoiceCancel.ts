/** The heading over the amount on a sales invoice. A cancelled invoice keeps its receipts, so its outstanding reads 0 without being paid. */
export const siHeroLabel = (status: string | null | undefined, outstandingSen: number): "Cancelled" | "Paid in full" | "Outstanding" =>
  String(status ?? "").toUpperCase() === "CANCELLED" ? "Cancelled" : outstandingSen === 0 ? "Paid in full" : "Outstanding";
