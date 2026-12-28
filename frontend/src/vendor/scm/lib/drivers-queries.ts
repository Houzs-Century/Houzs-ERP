
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';

export type DriverRow = {
  id: string;
  driver_code: string;
  name: string;
  full_name?: string | null;
  phone: string;
  ic_number: string | null;
  vehicle: string | null;
  in_house?: boolean;
  inHouse?: boolean;
  active: boolean;
  created_at: string;
  threepl_company_id?: string | null;
  warehouse_id?: string | null;
  // Office-maintained outsource-driver profile (owner 2026-11-28). The photo
  // itself streams from /drivers/:id/photo; this is only the R2 key marker.
  photo_r2_key?: string | null;
  license_no?: string | null;
  license_expiry?: string | null;
  address?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  personal_hidden?: boolean;
};

export type NewDriver = {
  threeplCompanyId?: string | null;
  driverCode?: string;
  name: string;
  fullName?: string | null;
  phone: string;
  icNumber?: string;
  vehicle?: string;
  inHouse?: boolean;
  active?: boolean;
  warehouseId?: string | null;
  licenseNo?: string | null;
  licenseExpiry?: string | null;
  address?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
};

export function useDrivers(opts?: { includeInactive?: boolean; enabled?: boolean }) {
  return useQuery({
    queryKey: ['drivers', opts?.includeInactive ?? false],
    queryFn: () => authedFetch<{ drivers: DriverRow[] }>(
      `/drivers${opts?.includeInactive ? '?active=false' : ''}`,
    ).then((r) => r.drivers),
    enabled: opts?.enabled ?? true,
    staleTime: 60_000,
  });
}

export function useCreateDriver() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: NewDriver) =>
      authedFetch<{ driver: DriverRow }>(`/drivers`, {
        method: 'POST', body: JSON.stringify(body),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['drivers'] }),
  });
}

export function useUpdateDriver() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: Partial<NewDriver> & { id: string }) =>
      authedFetch<{ driver: DriverRow }>(`/drivers/${id}`, {
        method: 'PATCH', body: JSON.stringify(body),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['drivers'] }),
  });
}
