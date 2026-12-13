import { correlatedFetch } from "../../lib/requestCorrelation";

const apiBase = (): string => (import.meta.env.VITE_API_URL as string) || (import.meta.env.PROD ? "" : "https://autocount-sync-api.houzs-erp.workers.dev");

/** A call to `/api/public/meetings` for the guest booking page (no login). Throws the hub's sentence on a refusal. */
export async function callGuestApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await correlatedFetch(`${apiBase()}/api/public/meetings${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  let body: (T & { error?: string }) | null = null;
  try {
    body = (await response.json()) as T & { error?: string };
  } catch {
    body = null;
  }
  if (!response.ok || !body) throw new Error(body?.error ?? "Something went wrong. Please try again.");
  return body;
}
