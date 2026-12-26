import { humanHttpMessage } from "../../api/client";
import { correlatedFetch } from "../../lib/requestCorrelation";

export interface Me {
  user: { id: number; name: string; email: string };
  threepl: { id: string; name: string };
}

export interface DeliveryItem {
  code: string;
  description: string;
  description2: string | null;
  qty: number;
  uom: string | null;
  category: string | null;
  variant: string | null;
  stock: "READY" | "PARTIAL" | "PENDING";
  poEta: string | null;
  incoming: Array<{ po: string; eta: string | null }>;
}

export type DpState = "PENDING_DELIVERY" | "PENDING_SCHEDULE" | "OVERDUE" | "DELIVERED";

export interface DeliveryJob {
  key: string;
  soDocNo: string | null;
  doNo: string;
  customer: string;
  address: string;
  phone: string | null;
  customerDate: string | null;
  plannedDate: string | null;
  exemptionDate: string | null;
  balanceSen: number | null;
  status: string;
  dpState: DpState;
  doDate: string | null;
  lorry: string | null;
  driver: string | null;
  helpers: string[];
  departedAt: string | null;
  arrivedAt: string | null;
  deliveredAt: string | null;
  proof: boolean;
  done: boolean;
  items: DeliveryItem[];
}

const KEY = "houzs.3pl.token";

export const threeplToken = {
  get: (): string => sessionStorage.getItem(KEY) ?? "",
  set: (t: string): void => sessionStorage.setItem(KEY, t),
  clear: (): void => sessionStorage.removeItem(KEY),
};

export class ThreeplApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const apiBase = (): string =>
  (import.meta.env.VITE_API_URL as string) ||
  (import.meta.env.PROD ? "" : "https://autocount-sync-api.houzs-erp.workers.dev");

async function send(method: "GET" | "POST", path: string, body: unknown): Promise<Response> {
  const token = threeplToken.get();
  const res = await correlatedFetch(`${apiBase()}/api/threepl${path}`, {
    method,
    headers: {
      ...(body === null ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === null ? undefined : JSON.stringify(body),
  });
  if (res.ok) return res;
  throw new ThreeplApiError(humanHttpMessage(res.status, await res.text().catch(() => "")), res.status);
}

async function call<T>(method: "GET" | "POST", path: string, body: unknown): Promise<T> {
  const res = await send(method, path, body);
  return (await res.json().catch(() => ({}))) as T;
}

type Session = { token: string; expiresAt: string; me: Me };

export const threeplApi = {
  signIn: (email: string, password: string) => call<Session>("POST", "/auth/login", { email, password }),
  forgot: (email: string) => call<{ ok: true }>("POST", "/auth/forgot", { email }),
  readLink: (token: string) => call<{ name: string; email: string; purpose: string }>("POST", "/auth/link", { token }),
  useLink: (token: string, password: string) =>
    call<{ email: string; token?: string; expiresAt?: string; me?: Me }>("POST", "/auth/link/use", { token, password }),
  me: () => call<Me>("GET", "/auth/me", null),
  signOut: () => call<{ ok: true }>("POST", "/auth/logout", {}),
  changePassword: (current: string, next: string) => call<{ token: string; expiresAt: string }>("POST", "/auth/password", { current, next }),
  deliveries: () => call<{ rows: DeliveryJob[] }>("GET", "/deliveries", null),
  setDate: (key: string, date: string) => call<{ ok: true; plannedDate: string }>("POST", "/deliveries/date", { key, date }),
  doPdf: async (key: string) => (await send("GET", `/deliveries/${encodeURIComponent(key)}/pdf`, null)).blob(),
};
