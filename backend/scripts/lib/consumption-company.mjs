/** The WHERE term that keeps a statement inside one company. A lot draw's own
 *  company_id is not the boundary (rows drawn before migration 20261227T1200
 *  carry the column default), so for that table the LOT's company decides.
 *  @param {string} table as the statement names it
 *  @param {string} value the placeholder or integer literal holding the company id */
export const companyClause = (table, value) =>
  /^("?scm"?\.)?"?inventory_lot_consumptions"?$/.test(table)
    ? `lot_id IN (SELECT id FROM scm.inventory_lots WHERE company_id = ${value})`
    : `company_id = ${value}`;

/** companyClause as a postgres.js fragment.
 *  @param {any} sql the client or transaction the statement runs on */
export const companyFragment = (sql, table, companyId) =>
  /^("?scm"?\.)?"?inventory_lot_consumptions"?$/.test(table)
    ? sql`lot_id IN (SELECT id FROM scm.inventory_lots WHERE company_id = ${companyId})`
    : sql`company_id = ${companyId}`;
