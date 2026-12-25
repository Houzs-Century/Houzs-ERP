/** The source type of the journal that books a merchant report line as another company's sale. Here, not beside its writer (acc/settlement-sold-by), so that the readers of report lines need not import it. */
export const SOLD_BY_SOURCE = 'SETTLEFOR';
export const soldByDocNo = (rowId: number): string => `${SOLD_BY_SOURCE}-${rowId}`;

/** Whose sale such a line is: the company's id when it has books here, else the account this company keeps for it. */
export type SoldByMark = { sold_by_company_id: number | null; sold_by_account_code: string | null };
export const SOLD_BY_COLUMNS = 'sold_by_company_id, sold_by_account_code';

export const isSoldByOther = (r: SoldByMark): boolean => r.sold_by_company_id != null || r.sold_by_account_code != null;
