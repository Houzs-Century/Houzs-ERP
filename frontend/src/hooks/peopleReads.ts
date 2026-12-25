import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { mayReadScmArea } from "../auth/requestRights";
import { isSalesDirectorUser } from "../auth/salesAccess";

export type PersonName = { id: number; name: string; department_name: string | null };
export type PeopleModule = "assr" | "projects" | "mail";

type DirectoryPerson = { userId: number | null; name: string; department: string };

async function fetchPeople(module: PeopleModule): Promise<PersonName[]> {
  if (module !== "mail") {
    const res = await api.get<{ people: PersonName[] }>(`/api/${module}/people`);
    return res.people;
  }
  const res = await api.get<{ me: DirectoryPerson | null; everyone: DirectoryPerson[] }>("/api/mail-center/directory");
  return [...(res.me ? [res.me] : []), ...res.everyone]
    .flatMap((p) => (p.userId == null ? [] : [{ id: p.userId, name: p.name, department_name: p.department || null }]))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const NOBODY: PersonName[] = [];

export function usePeopleNames(module: PeopleModule, enabled = true) {
  const q = useQuery({
    queryKey: ["people-names", module],
    queryFn: () => fetchPeople(module),
    staleTime: 5 * 60_000,
    enabled,
    retry: false,
  });
  const people = q.data ?? NOBODY;
  return useMemo(
    () => ({ people, loading: enabled && q.isPending, error: q.error }),
    [people, enabled, q.isPending, q.error],
  );
}

export function useMayReadMembers(): boolean {
  const { user, can } = useAuth();
  return can("users.read") || isSalesDirectorUser(user);
}

export function useMayReadScmArea(area: string): boolean {
  const { user, can, pageAccess } = useAuth();
  return mayReadScmArea(user, can, pageAccess, area);
}
