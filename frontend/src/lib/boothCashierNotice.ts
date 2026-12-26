export type BoothCashierStillOn = { id: number; code: string; name: string; company: string; same: "phone" | "name" };
type Response = { booth_cashiers?: BoothCashierStillOn[]; booth_cashiers_unchecked?: boolean } | null | undefined;

export function boothCashierWords(responses: unknown[], canOpen: boolean): { title: string; message: string; openId: number | null } | null {
  const said = responses as Response[];
  const found = new Map<number, BoothCashierStillOn>();
  for (const r of said) for (const c of r?.booth_cashiers ?? []) found.set(c.id, c);
  const unchecked = said.some((r) => r?.booth_cashiers_unchecked);
  if (found.size === 0) {
    return unchecked
      ? { title: "Check the booth cashiers", message: "The account can no longer sign in, but the booth cashier list could not be checked. Look in POS Admin, Cashiers.", openId: null }
      : null;
  }
  const list = [...found.values()];
  const lines = list.map((c) => `${c.code} ${c.name} (${c.company}): ${c.same === "phone" ? "same phone number" : "same name, check it is the same person"}`);
  return {
    title: "A booth cashier entry is still on",
    message: [
      "The account can no longer sign in. These booth cashier entries are still on:",
      ...lines,
      canOpen ? "Open it to switch it off. If it is not in the list, change to that company first." : "Ask a POS admin to switch it off.",
    ].join("\n"),
    openId: canOpen ? list[0].id : null,
  };
}
