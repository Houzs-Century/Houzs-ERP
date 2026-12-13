import { useMutation, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { scheduleBoardRefresh } from './delivery-planning-queries';

export type PhaseCrewPerson = { name: string; phone: string | null };
export type ProjectPhaseCrewVars = {
  id: string;
  phase: 'SETUP' | 'DISMANTLE';
  plate: string;
  drivers: PhaseCrewPerson[];
  helpers: PhaseCrewPerson[];
};

/** Put one lorry with its crew on a project's setup or dismantle (Last Mile
 *  To arrange). The server adds to the project's crew; it replaces nothing. */
export function useProjectPhaseCrew() {
  const qc = useQueryClient();
  return useMutation<{ ok: true }, Error, ProjectPhaseCrewVars>({
    mutationFn: ({ id, ...body }) =>
      authedFetch<{ ok: true }>(`/delivery-planning/project/${encodeURIComponent(id)}/crew`, {
        method: 'POST', body: JSON.stringify(body),
      }),
    onSuccess: () => {
      scheduleBoardRefresh(qc, [['delivery-planning'], ['fleet-day']]);
    },
  });
}
