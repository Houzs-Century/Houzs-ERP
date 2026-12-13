import { API_URL as SCM_API_URL } from '../../scm/lib/authed-fetch';

export { correlatedFetch } from '../../../lib/requestCorrelation';

/** owner 2026-12-09: 2990's commission settings stay in the POS. The vendored
 *  commission-api.ts calls this ERP route, which forwards to 2990's API with
 *  the caller's own bearer (backend/src/scm/routes/hr-pos2990.ts). */
export const COMMISSION_API_URL = `${SCM_API_URL}/hr/pos-2990`;
