import type { Figure } from "../../components/scm-v2/FigureTable";

const MONEY_FIGURES = new Set(["amount", "average", "sen", "revenue", "perTrip", "perOrder", "perLorry"]);

/** The figures a reader may see: every money column is left out for someone who sees money only on their own deliveries. */
export const withMoney = <T,>(figures: Array<Figure<T>>, showMoney: boolean): Array<Figure<T>> =>
  showMoney ? figures : figures.filter((f) => !MONEY_FIGURES.has(f.k));

export const OWN_MONEY_NOTE = "Amounts are shown only on your own deliveries. Totals are left out.";
